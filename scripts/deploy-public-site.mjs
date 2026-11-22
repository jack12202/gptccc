import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const PANEL_BASE = process.env.PANEL_BASE;
const PANEL_ENTRANCE = process.env.PANEL_ENTRANCE;
const PANEL_USER = process.env.PANEL_USER;
const PANEL_PASS = process.env.PANEL_PASS;
const PANEL_TARGET_DIR = process.env.PANEL_TARGET_DIR;

const API_PREFIX = "/api/v1";

const repoRoot = process.cwd();

class PanelClient {
  constructor() {
    this.cookies = new Map();
    this.token = "";
  }

  cookieHeader() {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }

  storeSetCookie(headers) {
    const setCookies = headers.getSetCookie?.() || [];
    for (const line of setCookies) {
      const pair = line.split(";", 1)[0];
      const idx = pair.indexOf("=");
      if (idx > 0) {
        this.cookies.set(pair.slice(0, idx), pair.slice(idx + 1));
      }
    }
  }

  async request(pathname, { method = "GET", headers = {}, body } = {}) {
    const finalHeaders = {
      EntranceCode: Buffer.from(PANEL_ENTRANCE).toString("base64"),
      ...headers
    };
    if (this.token) {
      finalHeaders.Authorization = this.token;
      finalHeaders["1Panel-Token"] = this.token;
      finalHeaders["X-Panel-Token"] = this.token;
      finalHeaders["X-Token"] = this.token;
    }
    const cookie = this.cookieHeader();
    if (cookie) finalHeaders.Cookie = cookie;
    const response = await fetch(`${PANEL_BASE}${pathname}`, {
      method,
      headers: finalHeaders,
      body
    });
    this.storeSetCookie(response.headers);
    const text = await response.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
    if (!response.ok) {
      throw new Error(`Panel request failed (${response.status})`);
    }
    return parsed;
  }

  async init() {
    await this.request(`/${PANEL_ENTRANCE}`);
  }

  get panelPublicKeyPem() {
    const encoded = this.cookies.get("panel_public_key");
    if (!encoded) throw new Error("panel_public_key cookie missing");
    return Buffer.from(decodeURIComponent(encoded), "base64").toString("utf8");
  }

  encryptPassword(plain) {
    const aesKeyHex = crypto.randomBytes(16).toString("hex");
    const iv = crypto.randomBytes(16);
    const rsaCipher = crypto.publicEncrypt(
      {
        key: this.panelPublicKeyPem,
        padding: crypto.constants.RSA_PKCS1_PADDING
      },
      Buffer.from(aesKeyHex, "utf8")
    ).toString("base64");

    const cipher = crypto.createCipheriv(
      "aes-256-cbc",
      Buffer.from(aesKeyHex, "utf8"),
      iv
    );
    const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]).toString("base64");
    return `${rsaCipher}:${iv.toString("base64")}:${encrypted}`;
  }

  async login() {
    await this.init();
    const payload = {
      name: PANEL_USER,
      password: this.encryptPassword(PANEL_PASS),
      authMethod: "session",
      language: "zh"
    };
    const result = await this.request(`${API_PREFIX}/auth/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });
    if (result?.data?.token) {
      this.token = result.data.token;
    }
    if (!this.token && this.cookies.size === 0) {
      throw new Error("1Panel login did not return session credentials");
    }
  }

  async saveTextFile(remoteFile, content) {
    const payload = {
      path: remoteFile,
      content
    };
    const result = await this.request(`${API_PREFIX}/files/save`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify(payload)
    });
    if (result?.code !== 200) {
      throw new Error(`Failed to save ${remoteFile}: ${JSON.stringify(result)}`);
    }
  }

  async uploadFile(remoteDir, localFile, remoteName) {
    const form = new FormData();
    const fileBuffer = fs.readFileSync(localFile);

    form.append("path", remoteDir);
    form.append("file", new Blob([fileBuffer]), remoteName);

    const result = await this.request(`${API_PREFIX}/files/upload`, {
      method: "POST",
      body: form
    });

    if (result?.code !== 200) {
      throw new Error(`Failed to upload ${remoteName}: ${JSON.stringify(result)}`);
    }
  }

}

// Public website only: never deploy activate/, admin/, APIs or runtime data.
function collect(directory, extensions) {
  return fs.readdirSync(directory, {withFileTypes:true}).flatMap(entry => {
    const full = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`Symlink not allowed: ${full}`);
    if (entry.isDirectory()) return collect(full, extensions);
    return extensions.test(entry.name) ? [full] : [];
  });
}
function deploymentFiles() {
  const roots = ['index.html','robots.txt','sitemap.xml','baidu_verify_codeva-pWYZ9Gvq7V.html','gpt-chongzhi/index.html'];
  const files = [...roots.map(f=>path.join(repoRoot,f)),
    ...collect(path.join(repoRoot,'blog'), /\.html$/),
    ...collect(path.join(repoRoot,'assets'), /\.(js|css|jpg|jpeg|png|webp|svg|ico)$/i)];
  for (const f of files) if (!fs.statSync(f).isFile()) throw new Error(`Missing file: ${f}`);
  // Assets first, homepage last. Upload endpoint writes temp files then renames.
  return files.sort((a,b)=>Number(a.endsWith('/index.html'))-Number(b.endsWith('/index.html')));
}
async function main() {
  const files = deploymentFiles();
  if (process.argv.includes('--dry-run')) {
    console.log(files.map(f=>path.relative(repoRoot,f)).join('\n'));
    return;
  }
for (const [name, value] of Object.entries({
  PANEL_BASE,
  PANEL_ENTRANCE,
  PANEL_USER,
  PANEL_PASS,
  PANEL_TARGET_DIR
})) {
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
}


  const client = new PanelClient();
  await client.login();
  for (const f of files) {
    const relative = path.relative(repoRoot,f).split(path.sep).join('/');
    const directory = path.posix.dirname(relative);
    const remote = directory==='.' ? PANEL_TARGET_DIR : `${PANEL_TARGET_DIR}/${directory}`;
    console.log(`Uploading public file: ${relative}`);
    await client.uploadFile(remote, f, path.posix.basename(relative));
  }
  console.log(`PUBLIC_SITE_DEPLOYED ${files.length} files; backend and activation pages untouched.`);
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
