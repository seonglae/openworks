import { expect, it } from "vitest";
import { imageSize, IMAGE_HEADER_BYTES } from "../src/imageSize.ts";

const header = (...fields: (string | number)[]) =>
  Uint8Array.from(fields.flatMap((x) => (typeof x === "number" ? [x] : Array.from(x, (c) => c.charCodeAt(0)))));

it.each(
  [
    header("\x89PNG\r\n\x1a\n", 0, 0, 0, 13, "IHDR", 0, 0, 2, 128, 0, 0, 1, 64),
    header("GIF87a", 128, 2, 64, 1),
    header("GIF89a", 128, 2, 64, 1),
    header("RIFF", 0, 0, 0, 0, "WEBPVP8 ", 0, 0, 0, 0, 0, 0, 0, 157, 1, 42, 128, 2, 64, 1),
    header("RIFF", 0, 0, 0, 0, "WEBPVP8X", 0, 0, 0, 0, 0, 0, 0, 0, 127, 2, 0, 63, 1, 0),
    header("RIFF", 0, 0, 0, 0, "WEBPVP8L", 0, 0, 0, 0, 47, 127, 194, 79, 0),
    header(255, 216, 255, 225, 0, 6, 255, 192, 0, 7, 255, 255, 194, 0, 17, 8, 1, 64, 2, 128),
    header(
      0,
      0,
      0,
      16,
      "ftypavif",
      0,
      0,
      0,
      0,
      "ispe",
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      80,
      0,
      0,
      0,
      40,
      "ispe",
      0,
      0,
      0,
      0,
      0,
      0,
      2,
      128,
      0,
      0,
      1,
      64,
    ),
  ].map((bytes, i) => ({ bytes, i })),
)("uses the full resolution from header $i including in a subarray", ({ bytes }) => {
  expect(imageSize(Uint8Array.of(12, ...bytes).subarray(1))).toEqual({ width: 640, height: 320 });
});

it("rejects invalid data and stops scanning at the end of the header budget", () => {
  const jpg = new Uint8Array(IMAGE_HEADER_BYTES + 32);
  jpg.set([255, 216, 255, 224, 255, 255]);
  jpg.set([255, 225, 255, 255], 65539);
  jpg.set([255, 192, 0, 17, 8, 1, 64, 2, 128], 131076);
  for (const bytes of [
    jpg,
    header("GIF89a", 0, 0, 1, 4),
    header("No image"),
    header(255, 216, 255, 192, 0, 7),
    header(255, 216, 255, 225, 0, 0),
    header("RIFF", 0, 0, 0, 0, "WEBPVP8L", 0, 0, 0, 0, 0, 1, 2, 3, 4),
  ])
    expect(imageSize(bytes)).toBeNull();
});
