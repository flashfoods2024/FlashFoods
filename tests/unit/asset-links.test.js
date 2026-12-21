import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import express from "express";
import { assetLinksRouter } from "../../routes/asset-links.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const assetLinksPath = path.join(
  __dirname,
  "..",
  "..",
  "public",
  ".well-known",
  "assetlinks.json",
);

test("serves Digital Asset Links from the well-known dot-directory", async () => {
  const app = express();
  app.use("/.well-known", assetLinksRouter);
  app.use(express.static(path.join(__dirname, "..", "..", "public")));

  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");

  try {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}/.well-known/assetlinks.json`,
    );
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /application\/json/);
    assert.equal(response.headers.get("cache-control"), "public, max-age=3600");
    assert.deepEqual(
      await response.json(),
      JSON.parse(await readFile(assetLinksPath, "utf8")),
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
