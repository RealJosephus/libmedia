#!/bin/bash
set -eo pipefail

cd "$(dirname "$0")/.."
decoders=(h264 hevc vvc av1 mpeg4 vp8 vp9 theora mpeg2video aac ac3 dca eac3 mp3 opus speex flac vorbis pcm
  adpcm bmp dvaudio dvvideo gif h261 h263 mjpeg msmpeg4 png ra rv tiff webp wma wmv mpeg1video truehd alac)
encoders=(x264 openh264 mpeg4 vp8 vp9 theora aac ac3 dca eac3 flac opus pcm speex vorbis mp3lame)

run() {
  if [[ ${PRINT_PLAN:-0} == 1 ]]; then
    echo "$@"
  else
    "$@"
  fi
}

build_variant() {
  local variant=$1 simd=0 atomic=0 wasm64=0 codec utility
  case "$variant" in
    baseline) ;;
    atomic) atomic=1 ;;
    simd) atomic=1; simd=1 ;;
    64) atomic=1; simd=1; wasm64=1 ;;
    *) echo "Unknown WASM variant: $variant" >&2; return 2 ;;
  esac

  for codec in mpeg1video truehd alac wmv mp3; do
    run ./build/build-ffmpeg-decoder.sh "$codec" "$simd" "$atomic" "$wasm64"
  done
  for codec in "${decoders[@]}"; do
    run ./build/build-decoder.sh "$codec" "$simd" "$atomic" "$wasm64"
  done
  local enabled_encoders=("${encoders[@]}")
  if [[ $atomic == 1 ]]; then
    enabled_encoders+=(x265 kvazaar av1)
  fi
  for codec in "${enabled_encoders[@]}"; do
    run ./build/build-encoder.sh "$codec" "$simd" "$atomic" "$wasm64"
  done
  for utility in resample scale stretchpitch; do
    run "./build/build-$utility.sh" "$simd" "$atomic" "$wasm64"
  done
}

if (($#)); then
  for variant in "$@"; do build_variant "$variant"; done
else
  for variant in baseline atomic simd 64; do build_variant "$variant"; done
fi
