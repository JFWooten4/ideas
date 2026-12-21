# IPFS forward directory

A local, read-only file catalog that gives each logical path a stable link and lets the reader choose an existing IPFS or Internet Archive destination. The prototype only builds links from a local manifest; it never uploads, pins, downloads, proxies, or queries either backend. Remote requests occur only when a reader follows an external link.

## Run locally

Requires Node.js 22 or newer. From this folder:

```sh
npm ci
npm test
npm start -- example-catalog.json
```

Open the localhost URL printed by the server. The example catalog is synthetic; its file links are not live mirrors. For your own catalog, copy it to `catalog.local.json`, replace the entries, and restart with `npm start -- catalog.local.json`. The optional last argument sets the port; `0` lets the OS choose an available port. The server binds only to IPv4 loopback.

- `files[].path` is a unique, case-sensitive display path. Keep it unchanged when a mirror moves to preserve the link.
- `ipfs.cid` is an existing CID in its usual CIDv0 or CIDv1 text form. Omit `ipfs.path` if the CID refers to the file itself; otherwise use the path within the IPFS directory.
- `archive.item` is an Internet Archive item identifier, and `archive.path` is the file path inside that item.
- Supply one or both destinations per file. An optional `gateway` must be an HTTPS origin and adds a separate browser link using [IPFS path-gateway addressing](https://docs.ipfs.tech/how-to/address-ipfs-on-web/#path-gateway). Without it the catalog only offers the native IPFS URI for that destination.

This explores the directory idea in https://github.com/JFWooten4/ideas/issues/4 without importing files or configuring a server like [copyparty](https://github.com/9001/copyparty) or the [Internet Archive CLI](https://github.com/jjjake/internetarchive). Entries are curated manually. The catalog checks link structure, not remote availability, byte identity across backends, gateway trust, or permission to share. There is no indexing, publishing, or account integration.
