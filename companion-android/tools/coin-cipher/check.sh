#!/bin/sh
# Checks CoinCipher.java against the Q-Proof engine, byte for byte, both ways, and against RFC 8452's first
# AES-256-GCM-SIV test vector. Needs a JDK and Node; run from anywhere: sh companion-android/tools/coin-cipher/check.sh
set -e
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
node "$here/engine.mjs" gen "$work/engine.tsv"
javac -d "$work/classes" "$here/../../app/src/main/java/app/qproof/companion/CoinCipher.java" "$here/Check.java"
java -cp "$work/classes" Check "$work/engine.tsv" "$work/java.tsv"
node "$here/engine.mjs" check "$work/java.tsv"
rm -rf "$work"
