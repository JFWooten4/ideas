import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { request } from "node:http";
import test from "node:test";
import { loadCatalog } from "../catalog.js";
import { directoryServer } from "../server.js";

const fixture = JSON.parse(await readFile(new URL("../example-catalog.json", import.meta.url)));
const [sample, archiveOnly] = fixture.files;

test("dual destinations preserve nested paths, reserved characters, and CID", () => {
  assert.deepEqual(loadCatalog(fixture).get(sample.path), [
    ["IPFS URI", `ipfs://${sample.ipfs.cid}/Hello%20%26%20goodbye.txt`],
    ["IPFS gateway", `https://ipfs.io/ipfs/${sample.ipfs.cid}/Hello%20%26%20goodbye.txt`],
    ["Internet Archive", `https://archive.org/download/${sample.archive.item}/letters/Hello%20%26%20goodbye.txt`],
  ]);
});

test("single destinations, CIDv0, and file-root CIDs work without a gateway", () => {
  const cid = "QmYwAPJzv5CZsnAzt8auVZRnL4iX3hkjvVZF3r6SPkUreC";
  const files = loadCatalog({ files: [archiveOnly, { path: "x", ipfs: { cid } }] });
  assert.deepEqual(files.get("x"), [["IPFS URI", "ipfs://" + cid]]);
  assert.equal(files.get(archiveOnly.path).length, 1);
});

test("invalid and duplicate entries fail before serving", () => {
  for (const bad of [
    { ...sample, path: "a/../x" },
    { ...sample, path: "/x" },
    { ...sample, path: "\ud800" },
    { ...sample, ipfs: { cid: "unparsed-cid" } },
    { ...sample, ipfs: { ...sample.ipfs, path: "a/./x" } },
    { ...sample, archive: { ...sample.archive, item: "../x" } },
    { ...sample, archive: { ...sample.archive, path: "folder\\file" } },
    { path: "x" },
    { ...sample, archive: { ...sample.archive, url: "https://example.com" } },
  ]) assert.throws(() => loadCatalog({ files: [bad] }));
  assert.throws(() => loadCatalog({ files: [sample, sample] }), /Duplicate/);
  for (const gateway of ["http://example.org", "https://x:y@example.org", "https://example.org/path"]) {
    assert.throws(() => loadCatalog({ files: [sample], gateway }), /HTTPS origin/);
  }
});

test("HTTP flow filters, follows a file, and offers only explicit destinations", async (t) => {
  const path = 'nested/<em>café #?.txt';
  const files = loadCatalog({ ...fixture, files: [...fixture.files, { ...archiveOnly, path }] });
  const server = directoryServer(files).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  const index = await fetch(origin + "/?q=CAF%C3%89");
  assert.equal(index.status, 200);
  assert.equal(index.headers.get("referrer-policy"), "no-referrer");
  const body = await index.text();
  assert.match(body, /1 of 3 files/);
  assert.match(body, /&lt;em&gt;café/);
  assert.doesNotMatch(body, /<em>|https:\/\/archive\.org/);
  const href = body.match(/href="(\/file\?path=[^"]+)"/)[1];
  const detail = await fetch(origin + href);
  assert.equal(detail.status, 200);
  assert.match(await detail.text(), /https:\/\/archive\.org\/download\/example-item-not-a-live-mirror\/Archive%20only\.txt/);
  const dual = await fetch(origin + "/file?path=" + encodeURIComponent(sample.path));
  const dualBody = await dual.text();
  assert.match(dualBody, /ipfs:\/\//);
  assert.match(dualBody, /https:\/\/ipfs\.io\/ipfs\//);
  assert.equal((await fetch(origin + "/file?path=missing")).status, 404);
  assert.equal((await fetch(origin + "/", { method: "POST" })).status, 405);
  assert.equal(await (await fetch(origin, { method: "HEAD" })).text(), "");
  const rejected = await new Promise((resolve, reject) => {
    const req = request(origin, { headers: { Host: "unrelated.test" } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end();
  });
  assert.equal(rejected, 403);
});
