import { CID } from "multiformats/cid";

function pathSegments(value) {
  if (typeof value !== "string" || !value.isWellFormed() || /[\\\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error("Expected a relative file path.");
  }
  const segments = value.split("/");
  if (segments.some((part) => !part || part === "." || part === "..")) {
    throw new Error("Expected a relative file path without dot segments.");
  }
  return segments.map(encodeURIComponent).join("/");
}

function record(value, allowed) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).some((key) => !allowed.includes(key))) throw new Error("Unexpected catalog fields.");
}

function gatewayOrigin(value) {
  if (value === undefined) return null;
  if (typeof value !== "string") throw new Error("Gateway must be an HTTPS origin.");
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.href !== url.origin + "/") {
    throw new Error("Gateway must be an HTTPS origin without credentials or a path.");
  }
  return url.origin;
}

export function loadCatalog(input) {
  record(input, ["gateway", "files"]);
  const gateway = gatewayOrigin(input.gateway);
  if (!Array.isArray(input.files)) throw new Error("Expected a files array.");
  const files = new Map();
  for (const file of input.files) {
    record(file, ["path", "ipfs", "archive"]);
    pathSegments(file.path);
    if (files.has(file.path)) throw new Error("Duplicate catalog path: " + JSON.stringify(file.path));
    const destinations = [];
    if (file.ipfs !== undefined) {
      record(file.ipfs, ["cid", "path"]);
      const cid = CID.parse(file.ipfs.cid).toString();
      const suffix = file.ipfs.path === undefined ? "" : "/" + pathSegments(file.ipfs.path);
      destinations.push(["IPFS URI", "ipfs://" + cid + suffix]);
      if (gateway) destinations.push(["IPFS gateway", gateway + "/ipfs/" + cid + suffix]);
    }
    if (file.archive !== undefined) {
      record(file.archive, ["item", "path"]);
      if (typeof file.archive.item !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(file.archive.item)) {
        throw new Error("Expected an Internet Archive item identifier.");
      }
      destinations.push(["Internet Archive", "https://archive.org/download/" + file.archive.item + "/" + pathSegments(file.archive.path)]);
    }
    if (!destinations.length) throw new Error("Every file needs an IPFS or Internet Archive destination.");
    files.set(file.path, destinations);
  }
  return files;
}
