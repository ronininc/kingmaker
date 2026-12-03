# Brain Library GGUF tensor manifest

The release asset `tensor-manifest.json` uses schema `kingmaker.gguf-tensor-manifest/1`. Pin the SHA-256 of the exact serialized asset in the consumer's trusted release data. The adjacent digest file conveys the value to release tooling. The consumer must obtain its expected digest through a trusted release pin.

- `model` identifies the repository, model tag, and release tag.
- `source` gives the GGUF version, published quantization, checkpoint length and SHA-256, pinned release-metadata SHA-256, and the ordered published part list with lengths and hashes.
- `geometry` carries the architecture, declared non-tokenizer metadata, and a projection of the checkpoint's KV and attention geometry. Missing declarations stay null. Tokenizer metadata bytes remain covered by the header and metadata digests.
- `header` describes the bytes from offset zero to the aligned tensor-data start, including the metadata and tensor directory. The metadata digest covers the GGUF prefix through the end of the key/value section.
- Each entry in `tensors` gives the tensor name, shape in GGML dimension order, storage dtype, checkpoint offset and length, ordered part ranges, and SHA-256. A tensor that crosses parts has multiple ranges. All offsets are zero-based and lengths describe exact byte counts. Hash the concatenated range bytes in order. Offsets and lengths exclude padding outside the tensor.

The generator reads the published parts in order, validates their individual hashes and the checkpoint hash, and hashes each tensor in the same bounded pass. It leaves the published parts intact. The verification command authenticates the manifest from its pin and rereads the full header, metadata block, and the first, middle, and last tensors.

```sh
python3 scripts/brain-library-tensor-manifest.py generate \
  PARTS_DIR MODEL_JSON MODEL_JSON_SHA256 OWNER/REPO QUANT TENSOR_MANIFEST_JSON
python3 scripts/brain-library-tensor-manifest.py verify \
  PARTS_DIR TENSOR_MANIFEST_JSON TENSOR_MANIFEST_SHA256
```
