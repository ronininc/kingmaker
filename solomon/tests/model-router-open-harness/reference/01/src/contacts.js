// Contact records. A contact is { id, name, email, company, createdAt }.

let nextId = 1;

export function normalizeEmail(email) {
  if (typeof email !== "string") return null;
  const trimmed = email.trim().toLowerCase();
  const parts = trimmed.split("@");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return trimmed;
}

export function createContact({ name, email, company = null }, now = new Date()) {
  if (!name || !String(name).trim()) throw new Error("a contact needs a name");
  return {
    id: `c_${nextId++}`,
    name: String(name).trim(),
    email: normalizeEmail(email),
    company,
    createdAt: now.toISOString(),
  };
}

export function findByEmail(contacts, email) {
  const wanted = normalizeEmail(email);
  if (!wanted) return null;
  return contacts.find((contact) => contact.email === wanted) || null;
}

export function contactsAtCompany(contacts, company) {
  return contacts.filter((contact) => contact.company === company);
}
