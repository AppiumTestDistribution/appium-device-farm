import { expect } from 'chai';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * The storage is set up in a separate process with a temporary HOME, because HOME and
 * DEVICE_FARM_HOME are read once, while the plugin loads. So the real folders are never touched.
 */
describe('Storage folder', () => {
  let tempDir: string;
  let home: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'device-farm-storage-'));
    home = path.join(tempDir, 'home');
    fs.mkdirSync(home);
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function initializeStorage(deviceFarmHome?: string) {
    const script = "require('./src/device-utils').initializeStorage()";
    execFileSync(process.execPath, ['-r', 'ts-node/register/transpile-only', '-e', script], {
      env: { ...process.env, HOME: home, USERPROFILE: home, DEVICE_FARM_HOME: deviceFarmHome },
      stdio: 'pipe',
    });
  }

  it('should be in DEVICE_FARM_HOME and leave HOME alone', () => {
    const deviceFarmHome = path.join(tempDir, 'device-farm');

    initializeStorage(deviceFarmHome);

    expect(fs.readdirSync(home)).to.be.empty;
    expect(fs.existsSync(path.join(deviceFarmHome, 'storage'))).to.be.true;
  });

  it('should be in the default folder without DEVICE_FARM_HOME', () => {
    initializeStorage();

    expect(fs.existsSync(path.join(home, '.cache', 'appium-device-farm', 'storage'))).to.be.true;
  });
});
