import assert from "node:assert/strict";
import test from "node:test";
import { preparePhoto, preparePhotoOrPdf } from "../src/lib/photoUpload.ts";

test("supported small photos are kept and PDFs preserve their contents", async () => {
  const png = new File(["photo bytes"], "photo.png", { type: "image/png" });
  assert.equal(await preparePhoto(png), png);
  const pdf = new File(["%PDF-1.5"], "receipt.pdf");
  const prepared = await preparePhotoOrPdf(pdf);
  assert.equal(prepared.type, "application/pdf");
  assert.equal(await prepared.text(), await pdf.text());
  await assert.rejects(preparePhotoOrPdf(pdf, 4), /PDF.*smaller/);
});

test("oversized images retry at a smaller size and release bitmap data", async t => {
  let released = false;
  const dimensions = [];
  const context = { fillRect() {}, drawImage() {} };
  const canvas = {
    getContext: () => context,
    toBlob(callback) {
      dimensions.push([this.width, this.height]);
      callback(new Blob([new Uint8Array(dimensions.length === 1 ? 100 : 25)], { type: "image/jpeg" }));
    },
  };
  const priorBitmap = globalThis.createImageBitmap;
  const priorDocument = globalThis.document;
  t.after(() => { globalThis.createImageBitmap = priorBitmap; globalThis.document = priorDocument; });
  globalThis.createImageBitmap = async () => ({ width: 4000, height: 3000, close: () => { released = true; } });
  globalThis.document = { createElement: () => canvas };
  const photo = new File([new Uint8Array(200)], "receipt.heic", { type: "image/heic" });
  const result = await preparePhoto(photo, { maxBytes: 50, maxEdge: 2400 });
  assert.deepEqual(dimensions, [[2400, 1800], [1800, 1350]]);
  assert.equal(result.name, "receipt.jpg");
  assert.equal(result.type, "image/jpeg");
  assert.equal(result.size, 25);
  assert.equal(released, true);
});
