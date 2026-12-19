"""Pack common Russian single-word vectors from the public Tayga archive."""

import argparse
from array import array
import io
import json
import math
from pathlib import Path
import re
import shutil
import struct
import sys
import tempfile
import zipfile


WORD = re.compile(r"[а-яё]+(?:-[а-яё]+)*")


def binary_rows(source, dimensions):
    while True:
        token = bytearray()
        character = source.read(1)
        while character in (b"\r", b"\n"):
            character = source.read(1)
        if not character:
            return
        while character != b" ":
            if not character:
                raise ValueError("Incomplete word in model.bin")
            token.extend(character)
            character = source.read(1)
        data = source.read(dimensions * 4)
        if len(data) != dimensions * 4:
            raise ValueError("Incomplete vector in model.bin")
        values = array("f")
        values.frombytes(data)
        if sys.byteorder != "little":
            values.byteswap()
        yield token.decode("utf-8"), values


def text_rows(source):
    for line in source:
        token, *values = line.decode("utf-8").split()
        yield token, values


def pack(archive_path, destination, limit):
    with zipfile.ZipFile(archive_path) as archive:
        member = next((name for name in archive.namelist() if Path(name).name == "model.bin"), None)
        binary = member is not None
        if not binary:
            member = next((name for name in archive.namelist() if Path(name).name == "model.txt"), None)
        if member is None:
            raise ValueError("No word2vec model.bin or model.txt in the archive")
        with io.BufferedReader(archive.open(member)) as source, tempfile.TemporaryFile() as vectors:
            _, dimensions = map(int, source.readline().split())
            if dimensions != 300:
                raise ValueError(f"Unexpected Tayga vector size: {dimensions}")
            words = []
            nouns = []
            seen = set()
            rows = binary_rows(source, dimensions) if binary else text_rows(source)
            for token, values in rows:
                word, _, tag = token.rpartition("_")
                word = word.lower()
                key = word.replace("ё", "е")
                if key in seen or len(word) > 32 or not WORD.fullmatch(word):
                    continue
                numbers = values if binary else list(map(float, values))
                if len(numbers) != dimensions:
                    raise ValueError(f"Invalid vector for {word}")
                magnitude = max(map(abs, numbers))
                if not math.isfinite(magnitude) or magnitude == 0:
                    continue
                scale = 127 / magnitude
                vectors.write(bytes(round(value * scale) & 255 for value in numbers))
                seen.add(key)
                if tag == "NOUN" and "-" not in word:
                    nouns.append(len(words))
                words.append(word)
                if len(words) >= limit:
                    break
            if len(words) != limit:
                raise ValueError(f"Expected {limit} distinct words, found {len(words)}")
            header = json.dumps(
                {"dimensions": dimensions, "words": words, "nouns": nouns[:6000]},
                ensure_ascii=False, separators=(",", ":"),
            ).encode("utf-8")
            destination.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as output:
                temp_path = Path(output.name)
            try:
                with temp_path.open("wb") as output:
                    output.write(b"TV01")
                    output.write(struct.pack("<I", len(header)))
                    output.write(header)
                    vectors.seek(0)
                    shutil.copyfileobj(vectors, output)
                temp_path.replace(destination)
            finally:
                temp_path.unlink(missing_ok=True)
    print(f"{len(words):,} words, {destination.stat().st_size / 1024**2:.1f} MiB: {destination}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--words", type=int, default=40000)
    args = parser.parse_args()
    if args.words < 5:
        parser.error("--words must be at least 5")
    pack(args.archive, args.output, args.words)
