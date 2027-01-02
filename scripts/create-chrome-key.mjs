import { createPublicKey, generateKeyPairSync } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const publicKeyPath = path.join(
  rootDir,
  "src",
  "extension",
  "chrome-public-key.txt",
);
const privateKeyPath = path.join(homedir(), "vot-direct-chrome.pem");

if (existsSync(publicKeyPath)) {
  console.log(`Existing Chrome public key preserved: ${publicKeyPath}`);
} else {
  if (!existsSync(privateKeyPath)) {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    writeFileSync(privateKeyPath, privateKey, { flag: "wx", mode: 0o600 });
  }
  const publicKey = createPublicKey(readFileSync(privateKeyPath));
  if (publicKey.asymmetricKeyType !== "rsa") {
    throw new Error("Expected an RSA public key");
  }
  const encoded = publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64");
  writeFileSync(publicKeyPath, `${encoded}\n`, { flag: "wx" });
  console.log(`Chrome public key saved: ${publicKeyPath}`);
  console.log(
    `Keep the private key secure and outside the repository: ${privateKeyPath}`,
  );
}
