import { generateKeyPair, randomBytes, sign, X509Certificate } from "node:crypto";
import { isIPv4 } from "node:net";
import { promisify } from "node:util";

const generateKeys = promisify(generateKeyPair);

// Only the DER types and lengths used by this fixed RSA-2048 leaf profile.
function der(tag, ...fields) {
  const body = Buffer.concat(fields);
  const n = body.length;
  const length = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
}

const sequence = (...fields) => der(0x30, ...fields);
const oid = (hex) => der(0x06, Buffer.from(hex, "hex"));
const bits = (data, unused = 0) => der(0x03, Buffer.from([unused]), data);

function time(ms) {
  const stamp = new Date(ms).toISOString().slice(0, 19).replace(/[-T:]/g, "") + "Z";
  return stamp < "2050" ? der(0x17, Buffer.from(stamp.slice(2))) : der(0x18, Buffer.from(stamp));
}

function extension(id, value, critical = false) {
  const flag = critical ? [der(0x01, Buffer.from([0xff]))] : [];
  return sequence(oid(id), ...flag, der(0x04, value));
}

/** Generate an ephemeral, self-signed server certificate for one IPv4 address. */
export async function generateCompanionTls(ipv4) {
  if (!isIPv4(ipv4)) throw new TypeError("Expected an IPv4 address / 需要 IPv4 地址");
  const { privateKey, publicKey } = await generateKeys("rsa", { modulusLength: 2048 });
  const algorithm = sequence(oid("2a864886f70d01010b"), der(0x05)); // sha256WithRSAEncryption
  const name = sequence(der(0x31, sequence(oid("550403"), der(0x0c, Buffer.from("Gloss Companion")))));
  const serial = randomBytes(20);
  serial[0] = (serial[0] & 0x7f) | 0x40; // Positive, nonzero, no redundant leading octet.
  const start = Date.now() - 60_000;
  const extensions = sequence(
    extension("551d13", sequence(), true), // basicConstraints: default cA = FALSE
    extension("551d0f", bits(Buffer.from([0xa0]), 5), true), // digitalSignature, keyEncipherment
    extension("551d25", sequence(oid("2b06010505070301"))), // extendedKeyUsage: serverAuth
    extension("551d11", sequence(der(0x87, Buffer.from(ipv4.split(".").map(Number))))), // SAN: iPAddress
  );
  const tbs = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))), // v3
    der(0x02, serial),
    algorithm,
    name,
    sequence(time(start), time(start + 7 * 86_400_000)),
    name,
    publicKey.export({ type: "spki", format: "der" }),
    der(0xa3, extensions),
  );
  const signed = sequence(tbs, algorithm, bits(sign("sha256", tbs, privateKey)));
  const leaf = new X509Certificate(signed);
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }),
    cert: leaf.toString(),
    fingerprint: leaf.fingerprint256,
  };
}
