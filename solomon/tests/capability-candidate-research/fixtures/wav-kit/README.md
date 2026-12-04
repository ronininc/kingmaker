# wav-kit

wav-kit converts WAV audio files to MP3 without any network access.

![build](https://img.shields.io/badge/build-passing-green.svg)

## Features

- Reads 16-bit and 24-bit PCM WAV files.
- Writes constant-bitrate MP3 at a chosen bitrate.
- Streams large files instead of loading them whole.

## Usage

```sh
npx wavkit convert input.wav output.mp3 --bitrate 192
```

The `wavkit convert` command exits with status 0 once the MP3 is written.

    import { convert } from 'wav-kit';
    await convert('input.wav', 'output.mp3');

## Licence

MIT
