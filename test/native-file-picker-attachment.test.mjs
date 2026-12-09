import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const swift=readFileSync(new URL('../app/Kingmaker.swift',import.meta.url),'utf8');
test('native chooser and paste use the same file attachment store, not composer paths',()=>{
  const picker=swift.split('@objc private func attachFile() {')[1]?.split('\n  }')[0];
  assert.match(picker,/o\.canChooseDirectories = false/);
  assert.match(picker,/if o\.runModal\(\) == \.OK \{ attach\(o\.urls\) \}/);
  assert.doesNotMatch(picker,/field\.stringValue/);
  assert.match(swift,/let urls = PastedMedia\.files\(from: pb\)[\s\S]*?attach\(urls\)/);
});
test('native store classifies MP4 and Markdown and gives unknown suffixes an opaque safe file name',()=>{
  assert.match(swift,/case "mp4", "mov", "m4v": return "Video"/);
  assert.match(swift,/case "md", "txt".*return "Document"/);
  assert.match(swift,/let ext = suppliedExt\.range.*\? "bin" : suppliedExt/);
  assert.match(swift,/ChatArtifact\(name: String\(source\.lastPathComponent\.prefix\(180\)\)/);
  assert.match(swift,/bytes <= 256 \* 1024 \* 1024/);
});
