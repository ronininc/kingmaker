import CryptoKit
import Foundation
import LocalAuthentication
import Security

// This sealed helper performs only device identity operations. No private key
// or shared secret crosses its stdin/stdout boundary.
@available(macOS 26, *)
enum InstallIdentity {
    static let service = "com.ronininc.solghost.install-identity.v1"
    static let domain = "ronin.kingmaker.install-identity/v1"
    static func fail(_ reason: String) -> NSError {
        NSError(domain: reason, code: 1)
    }
    static func hex<D: Sequence>(_ d: D) -> String where D.Element == UInt8 {
        d.map { String(format: "%02x", $0) }.joined()
    }
    static func digest(_ d: Data) -> String { hex(SHA256.hash(data: d)) }
    static func isHex(_ s: String, _ length: Int) -> Bool {
        s.utf8.count == length && s.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }
    struct Request: Decodable {
        let operation: String
        let installID: String
        let release: String
        let nonce: String
        let ciphertext: Data?
    }
    struct SealedKeys: Codable {
        let signing: Data
        let kem: Data
    }
    static func transcript(_ req: Request, _ signing: Data, _ kem: Data, _ cipher: Data) -> Data {
        // Fixed ASCII fields. Never sign a caller-supplied message.
        Data([domain, req.installID, req.release, req.nonce, digest(signing), digest(kem), digest(cipher)].joined(separator: "\n").utf8)
    }
    static func authenticator(_ key: SymmetricKey, _ text: Data) -> String {
        hex(HMAC<SHA256>.authenticationCode(for: text, using: key))
    }
    static func query(_ id: String) throws -> [String: Any] {
        var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service, kSecAttrAccount as String: id,
            kSecAttrSynchronizable as String: false]
        #if INSTALL_IDENTITY_QA
        // QA binary only. Never built into a release. Does not change defaults.
        guard let path = ProcessInfo.processInfo.environment["KM_QA_KEYCHAIN"] else { throw fail("QA_KEYCHAIN_REQUIRED") }
        var keychain: SecKeychain?
        guard SecKeychainOpen(path, &keychain) == errSecSuccess, let keychain else { throw fail("QA_KEYCHAIN_OPEN_FAILED") }
        q[kSecMatchSearchList as String] = [keychain]
        #endif
        return q
    }
    static func load(_ id: String) throws -> SealedKeys? {
        var q = try query(id)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        let context = LAContext()
        context.interactionNotAllowed = true
        q[kSecUseAuthenticationContext as String] = context
        var value: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &value)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let value = value as? Data, value.count <= 16384 else {
            throw fail("KEYCHAIN_READ_REFUSED_\(status)")
        }
        return try JSONDecoder().decode(SealedKeys.self, from: value)
    }
    static func storeNew(_ id: String, _ keys: SealedKeys) throws {
        var q = try query(id)
        #if INSTALL_IDENTITY_QA
        let keychains = q.removeValue(forKey: kSecMatchSearchList as String) as? [SecKeychain]
        q[kSecUseKeychain as String] = keychains?.first
        #endif
        q[kSecValueData as String] = try JSONEncoder().encode(keys)
        let status = SecItemAdd(q as CFDictionary, nil)
        guard status == errSecSuccess || status == errSecDuplicateItem else {
            throw fail("KEYCHAIN_CREATE_REFUSED_\(status)")
        }
    }
    static func requireLauncherParent() throws {
        #if !INSTALL_IDENTITY_QA
        let attributes = [kSecGuestAttributePid as String: NSNumber(value: getppid())] as CFDictionary
        let text = #"identifier "org.ronininc.launcher" and anchor apple generic and certificate leaf[subject.OU] = "W9DZM3W6QC" and (certificate leaf = H"7C46AC00FB169434B0C74C10AFBA16D43FFC4716" or certificate leaf = H"07A52A677FE1ACC9B6687219F2CEDD67BE3B14A8")"#
        var parent: SecCode?
        var requirement: SecRequirement?
        guard SecCodeCopyGuestWithAttributes(nil, attributes, [], &parent) == errSecSuccess,
              SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess,
              let parent, let requirement,
              SecCodeCheckValidity(parent, [], requirement) == errSecSuccess else {
            throw fail("SIGNED_LAUNCHER_PARENT_REQUIRED")
        }
        #endif
    }
    static func run(_ req: Request) throws -> [String: Any] {
        guard isHex(req.installID, 64), isHex(req.nonce, 64),
              req.release.utf8.count <= 32,
              req.release.range(of: #"^v[0-9]+\.[0-9]+\.[0-9]+$"#, options: .regularExpression) != nil else { throw fail("INVALID_REQUEST") }
        var out: [String: Any] = ["schema": domain, "operation": req.operation, "installID": req.installID, "nonce": req.nonce, "release": req.release]
        guard req.operation == "enroll" || req.operation == "public" || req.operation == "prove" else { throw fail("INVALID_OPERATION") }
        guard SecureEnclave.isAvailable else { throw fail("SECURE_ENCLAVE_REQUIRED") }
        if try load(req.installID) == nil, req.operation == "enroll" {
            let signing = try SecureEnclave.MLDSA65.PrivateKey()
            let kem = try SecureEnclave.MLKEM768.PrivateKey()
            try storeNew(req.installID, SealedKeys(signing: signing.dataRepresentation, kem: kem.dataRepresentation))
        }
        guard let sealed = try load(req.installID) else { throw fail("DEVICE_IDENTITY_NOT_ENROLLED") }
        let signing = try SecureEnclave.MLDSA65.PrivateKey(dataRepresentation: sealed.signing)
        let kem = try SecureEnclave.MLKEM768.PrivateKey(dataRepresentation: sealed.kem)
        let signingPublic = signing.publicKey.rawRepresentation
        let kemPublic = kem.publicKey.rawRepresentation
        if req.operation == "prove" {
            guard let ciphertext = req.ciphertext, ciphertext.count == 1088 else { throw fail("INVALID_CIPHERTEXT") }
            let message = transcript(req, signingPublic, kemPublic, ciphertext)
            out["signature"] = try signing.signature(for: message).base64EncodedString()
            out["authenticator"] = try authenticator(kem.decapsulate(ciphertext), message)
        } else {
            out["signingPublic"] = signingPublic.base64EncodedString()
            out["kemPublic"] = kemPublic.base64EncodedString()
        }
        return out
    }
}
@main
struct Main {
    static func main() {
        guard CommandLine.arguments.count == 1, #available(macOS 26, *) else {
            FileHandle.standardError.write(Data("macOS 26 or newer is required for device identity\n".utf8))
            exit(1)
        }
        do {
            try InstallIdentity.requireLauncherParent()
            var data = Data()
            while let chunk = try FileHandle.standardInput.read(upToCount: 4096), !chunk.isEmpty {
                data.append(chunk)
                if data.count > 16384 { throw InstallIdentity.fail("REQUEST_TOO_LARGE") }
            }
            let req = try JSONDecoder().decode(InstallIdentity.Request.self, from: data)
            let reply = try InstallIdentity.run(req)
            FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: reply, options: [.sortedKeys]))
        } catch {
            // Never emit raw requests, Keychain payloads or private material.
            let domain = (error as NSError).domain
            FileHandle.standardError.write(Data("Device identity refused (\(domain))\n".utf8))
            exit(1)
        }
    }
}
