import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { sha } from "./source";

export const maxCiphertext = 768 * 1024 * 1024;

// Only operator-selected, local, owner-only paths. The parent of a new
// extraction must already be private; never reuse a directory or follow a link.
export function privateFolder(name: string, create = false) {
  if (!name || !path.isAbsolute(name) || path.resolve(name) !== name)
    throw Error("Use a canonical absolute path");
  const parent = create ? path.dirname(name) : name;
  const stat = fs.lstatSync(parent);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    stat.mode & 0o077 ||
    fs.realpathSync(parent) !== parent
  )
    throw Error("Private directory required");
  for (let d = parent; ; d = path.dirname(d)) {
    if (d === process.cwd() || fs.existsSync(path.join(d, ".git")))
      throw Error("Outside working copies only");
    if (d === path.dirname(d)) break;
  }
  if (create) fs.mkdirSync(name, { mode: 0o700 });
  return name;
}

function withRegular<T>(file: string, maxBytes: number, fn: (fd: number, size: number) => T) {
  if (!path.isAbsolute(file) || fs.realpathSync(file) !== file) throw Error("Unexpected file location");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.getuid?.() ||
      stat.mode & 0o077 ||
      !stat.size ||
      stat.size > maxBytes
    )
      throw Error("Only private regular files are allowed");
    const value = fn(fd, stat.size);
    const end = fs.fstatSync(fd);
    if (stat.ctimeMs !== end.ctimeMs || stat.size !== end.size || fs.lstatSync(file).ino !== end.ino)
      throw Error("File changed");
    return value;
  } finally {
    fs.closeSync(fd);
  }
}

export function readLocal(file: string, maxBytes: number) {
  return withRegular(file, maxBytes, (fd, size) => {
    const data = fs.readFileSync(fd);
    if (data.length !== size) throw Error("File changed");
    return data;
  });
}

// Never load multiple historical archives into memory to verify retained files.
export function inspectCiphertext(file: string, digest?: string) {
  return withRegular(file, maxCiphertext, (fd, size) => {
    if (digest) {
      const hash = createHash("sha256");
      const block = Buffer.allocUnsafe(Math.min(size, 1024 * 1024));
      let remaining = size;
      while (remaining > 0) {
        const count = fs.readSync(fd, block, 0, Math.min(remaining, block.length), null);
        if (!count) throw Error("Archive shortened");
        hash.update(block.subarray(0, count));
        remaining -= count;
      }
      if (hash.digest("hex") !== digest) throw Error("Archive digest mismatch");
    }
    return size;
  });
}

export function checkedLocal(file: string, digest: string, limit: number) {
  if (!/^[0-9a-f]{64}$/.test(digest)) throw Error("Independent digest required");
  const data = readLocal(file, limit);
  if (sha(data) !== digest) throw Error("Local checksum mismatch");
  return data;
}

export function writeMember(dir: string, name: string, value: Buffer | string) {
  if (!/^[a-z0-9][a-z0-9_.-]{0,148}$/.test(name)) throw Error("Invalid member");
  const data = Buffer.from(value);
  const file = path.join(dir, name);
  const digest = sha(data);
  // A restricted offline Node process cannot use fsync. Require synchronous
  // writes on the exclusively created file, then re-open and check its bytes.
  const { O_WRONLY, O_CREAT, O_EXCL, O_SYNC, O_NOFOLLOW } = fs.constants;
  if (!O_SYNC || !O_NOFOLLOW) throw Error("Unsupported local filesystem flags");
  const fd = fs.openSync(file, O_WRONLY | O_CREAT | O_EXCL | O_SYNC | O_NOFOLLOW, 0o600);
  try {
    fs.writeFileSync(fd, data);
  } finally {
    fs.closeSync(fd);
  }
  checkedLocal(file, digest, data.length);
  return { name, sha256: digest, bytes: data.length };
}
