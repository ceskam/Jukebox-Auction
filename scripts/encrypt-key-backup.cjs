const crypto = require("node:crypto");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");

const [outputPath, keychainService] = process.argv.slice(2);
if (!outputPath || !keychainService) {
  throw new Error("Usage: node encrypt-key-backup.cjs OUTPUT_PATH KEYCHAIN_SERVICE");
}

const chunks = [];
process.stdin.on("data", (chunk) => chunks.push(chunk));
process.stdin.on("end", () => {
  const input = Buffer.concat(chunks);
  if (!input.length) throw new Error("Backup input was empty.");

  const password = process.env.BACKUP_PASSWORD || crypto.randomBytes(32).toString("base64url");
  if (!process.env.BACKUP_PASSWORD) {
    try {
      execFileSync(
        "/usr/bin/security",
        ["add-generic-password", "-U", "-a", process.env.USER || "chace", "-s", keychainService, "-w", password],
        { stdio: "ignore" },
      );
    } catch {
      throw new Error("Could not store the backup recovery password in the macOS login Keychain.");
    }
  }

  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(input), cipher.final()]);
  const tag = cipher.getAuthTag();
  const magic = Buffer.from("ADBCOINKEYS1\0\0\0\0", "ascii");
  const packed = Buffer.concat([magic, salt, iv, tag, ciphertext]);
  fs.writeFileSync(outputPath, packed, { mode: 0o600, flag: "wx" });

  const verifyKey = crypto.scryptSync(password, packed.subarray(16, 32), 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const decipher = crypto.createDecipheriv("aes-256-gcm", verifyKey, packed.subarray(32, 44));
  decipher.setAuthTag(packed.subarray(44, 60));
  const verified = Buffer.concat([decipher.update(packed.subarray(60)), decipher.final()]);
  if (input.length !== verified.length || !crypto.timingSafeEqual(input, verified)) {
    throw new Error("Encrypted backup verification failed.");
  }
});
