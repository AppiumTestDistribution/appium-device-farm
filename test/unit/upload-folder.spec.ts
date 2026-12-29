import archiver from 'archiver';
import axios from 'axios';
import { expect } from 'chai';
import { ChildProcess, execSync, fork } from 'child_process';
import { once } from 'events';
import FormData from 'form-data';
import * as fs from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';

const ROOT = process.cwd();
const SERVER = path.join(ROOT, 'test', 'unit', 'fixtures', 'plugin-server.ts');
const DEFAULT_FOLDER = 'home/.cache/appium-device-farm';
const CUSTOM_FOLDER = 'device-farm';
const WDA_BUNDLE_ID = 'com.example.WebDriverAgentRunner';

async function createWda() {
  const archive = archiver('zip');
  archive.append(
    `<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${WDA_BUNDLE_ID}</string></dict></plist>`,
    { name: 'Payload/WebDriverAgentRunner-Runner.app/Info.plist' },
  );
  archive.finalize();
  const chunks: Uint8Array[] = [];
  for await (const chunk of archive) {
    chunks.push(chunk as Uint8Array);
  }
  return Buffer.concat(chunks);
}

/**
 * The server runs with a temporary HOME, next to the temporary DEVICE_FARM_HOME. So a file in the
 * wrong folder is noticed and the real folders are never touched.
 */
describe('Upload folder', () => {
  for (const folder of [CUSTOM_FOLDER, DEFAULT_FOLDER]) {
    describe(`${folder === CUSTOM_FOLDER ? 'with' : 'without'} DEVICE_FARM_HOME`, () => {
      const assets = `${folder}/assets`;
      let tempDir: string;
      let server: ChildProcess;
      let url: string;

      before(async function () {
        this.timeout(60000);
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'device-farm-apps-'));
        fs.mkdirSync(path.join(tempDir, folder), { recursive: true });
        const database = path.join(tempDir, folder, 'device-farm-latest.db');
        execSync('npx prisma migrate deploy', {
          cwd: ROOT,
          env: { ...process.env, DATABASE_URL: `file:${database}` },
          stdio: 'pipe',
        });
        url = `http://127.0.0.1:${await startServer()}/device-farm`;
      });

      after(async () => {
        if (server?.kill()) {
          await once(server, 'exit');
        }
        fs.rmSync(tempDir, { recursive: true, force: true });
      });

      afterEach(() => {
        fs.rmSync(path.join(tempDir, assets), { recursive: true, force: true });
      });

      function startServer() {
        const home = path.join(tempDir, 'home');
        const logFile = path.join(tempDir, 'server.log');
        const log = fs.openSync(logFile, 'w');
        server = fork(SERVER, {
          cwd: ROOT,
          env: {
            ...process.env,
            HOME: home,
            USERPROFILE: home,
            DEVICE_FARM_HOME: folder === CUSTOM_FOLDER ? path.join(tempDir, folder) : undefined,
          },
          execArgv: ['-r', 'ts-node/register/transpile-only'],
          stdio: ['ignore', log, log, 'ipc'],
        });
        return new Promise<number>((resolve, reject) => {
          server.once('exit', () => reject(new Error(fs.readFileSync(logFile, 'utf-8'))));
          server.once('message', (port) => {
            server.removeAllListeners('exit');
            resolve(port as number);
          });
        });
      }

      async function upload(name: string, content: Buffer | string = name) {
        const form = new FormData();
        form.append('file', content, name);
        const { data } = await axios.post(`${url}/api/dashboard/upload`, form, {
          headers: form.getHeaders(),
        });
        return data;
      }

      /** Uploads an app and saves its details, which are two requests in the dashboard as well. */
      async function addApp(name: string): Promise<string> {
        const { file, bundleId } = await upload(name);
        await axios.post(`${url}/api/dashboard/uploadedAppInformation`, { file, bundleId });
        return file.filename;
      }

      function deleteApp(id: string) {
        return axios.post(`${url}/api/dashboard/deleteUploadedApp`, { id });
      }

      async function listApps() {
        const { data } = await axios.get(`${url}/api/dashboard/uploadedApps`);
        return data.map((app: any) => app.uploadedFileName);
      }

      function download(file: string) {
        return axios.get(`${url}/apps/${file}`, { validateStatus: null });
      }

      /** The uploaded files in both folders, no matter which one should be used. */
      function listFiles() {
        return [`${CUSTOM_FOLDER}/assets`, `${DEFAULT_FOLDER}/assets`]
          .filter((dir) => fs.existsSync(path.join(tempDir, dir)))
          .flatMap((dir) => fs.readdirSync(path.join(tempDir, dir)).map((file) => `${dir}/${file}`))
          .sort();
      }

      it('should save an app in the folder it is served from', async () => {
        const { file } = await upload('demo.apk', 'content of the app');

        expect(listFiles()).to.deep.equal([`${assets}/${file.filename}`]);
        expect((await download(file.filename)).data).to.equal('content of the app');
      });

      it('should delete the file of an app', async () => {
        const app = await addApp('demo.apk');
        const otherApp = await addApp('other.apk');

        await deleteApp(app);

        expect(await listApps())
          .to.include(otherApp)
          .and.not.include(app);
        expect(listFiles()).to.deep.equal([`${assets}/${otherApp}`]);
        expect((await download(app)).status).to.equal(404);
        expect((await download(otherApp)).status).to.equal(200);
      });

      it('should delete an app whose file is missing', async () => {
        const app = await addApp('demo.apk');
        fs.rmSync(path.join(tempDir, assets, app));

        await deleteApp(app);

        expect(await listApps()).to.not.include(app);
      });

      it('should read the bundle id of the resigned WDA', async () => {
        const { bundleId } = await upload('wda-resign.ipa', await createWda());

        expect(bundleId).to.equal(WDA_BUNDLE_ID);
        expect(listFiles()).to.deep.equal([`${assets}/wda-resign.ipa`, `${assets}/wda-resign.zip`]);
      });

      describe('and a device on another node', () => {
        let node: http.Server;
        let device: Record<string, string>;
        let receivedFiles: string[];

        before(async () => {
          node = http.createServer(async (request, response) => {
            const chunks: Uint8Array[] = [];
            for await (const chunk of request) {
              chunks.push(chunk);
            }
            receivedFiles.push(Buffer.concat(chunks).toString('latin1'));
            response.setHeader('content-type', 'application/json');
            response.end(JSON.stringify({ file: { path: 'wda-resign.ipa' } }));
          });
          node.listen(0, '127.0.0.1');
          await once(node, 'listening');

          const host = `http://127.0.0.1:${(node.address() as AddressInfo).port}`;
          const nodeId = 'mac-mini';
          await axios.post(`${url}/api/dashboard/node`, {
            id: nodeId,
            name: nodeId,
            host,
            os: 'mac',
            jwtSecretToken: 'secret',
          });
          device = { udid: 'iphone', name: 'iPhone', platform: 'ios', sdk: '18', host, nodeId };
          await axios.post(`${url}/api/register?type=add`, [device]);
        });

        after(async () => {
          await axios.post(`${url}/api/register?type=remove`, [device]);
          node.close();
        });

        beforeEach(() => {
          receivedFiles = [];
        });

        it('should send the resigned WDA to the node', async () => {
          const wda = await createWda();

          await upload('wda-resign.ipa', wda);

          expect(receivedFiles).to.have.length(1);
          expect(receivedFiles[0]).to.include(wda.toString('latin1'));
        });

        it('should save an app when there is no WDA to send', async () => {
          const { file } = await upload('demo.apk');

          expect(receivedFiles).to.be.empty;
          expect(listFiles()).to.deep.equal([`${assets}/${file.filename}`]);
        });
      });

      // Has to come last, because the database is in the same folder
      describe('and the folder removed', () => {
        before(() => {
          fs.rmSync(path.join(tempDir, folder), { recursive: true });
        });

        it('should save an app', async () => {
          const { file } = await upload('demo.apk');

          expect(listFiles()).to.deep.equal([`${assets}/${file.filename}`]);
        });
      });
    });
  }
});
