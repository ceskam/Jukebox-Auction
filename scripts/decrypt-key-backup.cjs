const crypto = require("node:crypto");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");

const [archivePath, keychainService] = process.argv.slice(2);
if (!archivePath || !keychainService) {
  throw new Error("Usage: node decrypt-key-backup.cjs ARCHIVE_PATH KEYCHAIN_SERVICE");
}

const packed = fs.readFileSync(archivePath);
const magic = Buffer.from("ADBCOINKEYS1\0\0\0\0", "ascii");
if (packed.length < 61 || !packed.subarray(0, 16).equals(magic)) {
  throw new Error("This is not an AdBidCoin AES-256-GCM key archive.");
}

const password = process.env.BACKUP_PASSWORD || execFileSync(
  "/usr/bin/security",
  ["find-generic-password", "-a", process.env.USER || "chace", "-s", keychainService, "-w"],
  { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
).trim();
const key = crypto.scryptSync(password, packed.subarray(16, 32), 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
const decipher = crypto.createDecipheriv("aes-256-gcm", key, packed.subarray(32, 44));
decipher.setAuthTag(packed.subarray(44, 60));
process.stdout.write(Buffer.concat([decipher.update(packed.subarray(60)), decipher.final()]));
