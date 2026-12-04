// sharp ships types at ./lib/index.d.ts, but its package.json "exports" map has
// no "types" condition, so `moduleResolution: bundler` (this server's tsconfig)
// cannot see them and reports TS7016. sharp is exercised through the single
// bounded helper in runtime/image-normalize.ts and is runtime-verified; this
// ambient declaration keeps the server build clean without pulling in a
// deprecated @types/sharp.
declare module 'sharp';
