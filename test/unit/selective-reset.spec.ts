import { Prisma, PrismaClient } from '@prisma/client';
import { expect } from 'chai';
import { execSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import _ from 'lodash';
import * as os from 'os';
import * as path from 'path';

const ROOT = process.cwd();
const DATABASE = 'device-farm-latest.db';
const HOST = 'http://192.168.0.10:4723';

const SESSION_TABLES = ['Build', 'Session', 'SessionLog', 'TestEventJournal'];
const APP_TABLES = ['AppInformation'];
const DEVICE_TABLES = ['Device', 'DeviceTags', 'TeamDevice'];
const TEAM_TABLES = ['Team', 'TeamMember', 'TeamDevice'];
const USER_TABLES = ['User', 'ApiToken', 'Node'];

const SESSION_FILES = [
  'assets/sessions/session/device_log.json',
  'assets/sessions/session/video/session.mp4',
];
const APP_FILES = ['assets/file-1.apk', 'assets/wda-resign.ipa'];
const OTHER_FILES = ['goIOS/ios', 'metadata.json'];

type Tables = Record<string, Record<string, unknown>[]>;

/**
 * Runs the scripts like `appium plugin run device-farm <command>` does, as separate processes,
 * against a temporary DEVICE_FARM_HOME.
 */
describe('Selective reset', () => {
  let tempDir: string;
  let emptyDatabase: string;
  let home: string;

  before(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'device-farm-reset-'));
    emptyDatabase = path.join(tempDir, DATABASE);
    execSync('npx prisma migrate deploy', {
      cwd: ROOT,
      env: { ...process.env, DATABASE_URL: `file:${emptyDatabase}` },
      stdio: 'pipe',
    });
  });

  after(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(tempDir, 'home-'));
  });

  function run(command: string) {
    const [name, ...args] = command.split(' ');
    const { appium } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
    const script = appium.scripts[name].replace(/^lib\/(.*)\.js$/, '$1.ts');
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ['-r', 'ts-node/register/transpile-only', script, ...args],
      {
        cwd: ROOT,
        encoding: 'utf-8',
        // These commands delete data, so keep them away from the real home folder as well
        env: { ...process.env, DEVICE_FARM_HOME: home, HOME: home, USERPROFILE: home },
      },
    );
    return { status, output: stdout + stderr };
  }

  async function withDatabase<T>(callback: (db: PrismaClient) => Promise<T>) {
    const url = `file:${path.join(home, DATABASE)}`;
    const db = new PrismaClient({ datasources: { db: { url } } });
    try {
      return await callback(db);
    } finally {
      await db.$disconnect();
    }
  }

  function readTables() {
    return withDatabase(async (db) => {
      const tables: Tables = {};
      for (const table of Object.values(Prisma.ModelName)) {
        const rows = await db.$queryRawUnsafe<Tables[string]>(`SELECT * FROM "${table}"`);
        tables[table] = rows.map((row) => _.omit(row, 'updated_at'));
      }
      return tables;
    });
  }

  function listFiles(folder = home): string[] {
    return fs
      .readdirSync(folder, { withFileTypes: true })
      .flatMap((entry) => {
        const entryPath = path.join(folder, entry.name);
        return entry.isDirectory() ? listFiles(entryPath) : path.relative(home, entryPath);
      })
      .map((file) => file.split(path.sep).join('/'))
      .filter((file) => !file.startsWith(DATABASE));
  }

  function createFiles() {
    for (const file of [...SESSION_FILES, ...APP_FILES, ...OTHER_FILES]) {
      fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
      fs.writeFileSync(path.join(home, file), file);
    }
  }

  /** Adds one row to every table, connected to each other like the plugin does it. */
  function createRows() {
    fs.copyFileSync(emptyDatabase, path.join(home, DATABASE));
    return withDatabase(async (db) => {
      await db.user.create({
        data: {
          id: 'user',
          firstname: 'Ada',
          lastname: 'Lovelace',
          username: 'ada',
          password: 'hash',
          accessKey: 'ada_key',
        },
      });
      await db.apiToken.create({
        data: { id: 'token', name: 'ci', token: 'secret', userId: 'user' },
      });
      await db.team.create({ data: { id: 'team', name: 'QA' } });
      await db.teamMember.create({ data: { userId: 'user', teamId: 'team' } });
      await db.node.create({
        data: {
          id: 'node',
          name: 'mac-mini',
          host: HOST,
          os: 'mac',
          jwtSecretToken: 'secret',
          addedBy: 'user',
        },
      });
      await db.device.create({
        data: {
          id: 'device',
          udid: 'emulator-5554',
          host: HOST,
          nodeId: 'node',
          platform: 'android',
          version: '14',
          name: 'Pixel 8',
        },
      });
      await db.deviceTags.create({ data: { host: HOST, udid: 'emulator-5554', tags: 'smoke' } });
      await db.teamDevice.create({ data: { deviceId: 'device', teamId: 'team' } });
      await db.build.create({ data: { id: 'build', name: 'Nightly' } });
      await db.session.create({
        data: {
          id: 'session',
          buildId: 'build',
          desiredCapabilities: '{}',
          sessionCapabilities: '{}',
          nodeId: 'node',
          hasLiveVideo: false,
          deviceUdid: 'emulator-5554',
          devicePlatform: 'android',
          deviceVersion: '14',
        },
      });
      await db.sessionLog.create({
        data: {
          sessionId: 'session',
          url: '/session/session/click',
          method: 'POST',
          title: 'Click',
          response: '{}',
        },
      });
      await db.testEventJournal.create({
        data: {
          session_id: 'session',
          event_uuid: 'event',
          event_type: 'test',
          event_sub_type: 'test',
          name: 'Login',
          scopes: '[]',
          file: 'login.spec.js',
        },
      });
      await db.appInformation.create({
        data: {
          fileName: 'demo.apk',
          uploadedFileName: 'file-1.apk',
          path: '/device-farm/apps/file-1.apk',
          platform: 'android',
        },
      });
    });
  }

  /** Expects the command to clear exactly these tables and files, and to keep all the others. */
  async function expectReset(
    command: string,
    cleared: { tables: string[]; files: string[] },
    changed: (before: Tables) => Tables = () => ({}),
  ) {
    createFiles();
    await createRows();
    const tablesBefore = await readTables();
    const filesBefore = listFiles();
    for (const [table, rows] of Object.entries(tablesBefore)) {
      expect(rows, `sample data for ${table}`).to.have.lengthOf(1);
    }

    const { status, output } = run(command);

    expect(status, output).to.equal(0);
    expect(await readTables()).to.deep.equal({
      ...tablesBefore,
      ...changed(tablesBefore),
      ...Object.fromEntries(cleared.tables.map((table) => [table, []])),
    });
    expect(listFiles()).to.have.members(_.difference(filesBefore, cleared.files));
  }

  it('reset-sessions-only clears sessions and nothing else', async () => {
    await expectReset('reset-sessions-only', { tables: SESSION_TABLES, files: SESSION_FILES });
  });

  it('reset-preserve-users clears sessions and apps', async () => {
    await expectReset('reset-preserve-users', {
      tables: [...SESSION_TABLES, ...APP_TABLES],
      files: [...SESSION_FILES, ...APP_FILES],
    });
  });

  it('reset-preserve-teams clears sessions, apps and device details', async () => {
    await expectReset('reset-preserve-teams', {
      tables: [...SESSION_TABLES, ...APP_TABLES, ...DEVICE_TABLES],
      files: [...SESSION_FILES, ...APP_FILES],
    });
  });

  it('reset --skip-users keeps users and the nodes they added', async () => {
    await expectReset('reset --skip-users', {
      tables: [...SESSION_TABLES, ...APP_TABLES, ...DEVICE_TABLES, ...TEAM_TABLES, 'ApiToken'],
      files: [...SESSION_FILES, ...APP_FILES],
    });
  });

  it('reset --skip-teams --skip-users keeps teams and their members', async () => {
    await expectReset('reset --skip-teams --skip-users', {
      tables: [...SESSION_TABLES, ...APP_TABLES, ...DEVICE_TABLES, 'ApiToken'],
      files: [...SESSION_FILES, ...APP_FILES],
    });
  });

  it('reset --skip-teams keeps teams, but not the members it deletes', async () => {
    await expectReset('reset --skip-teams', {
      tables: [...SESSION_TABLES, ...APP_TABLES, ...DEVICE_TABLES, ...USER_TABLES, 'TeamMember'],
      files: [...SESSION_FILES, ...APP_FILES],
    });
  });

  it('reset --skip-tokens keeps the users as well, because tokens belong to them', async () => {
    await expectReset('reset --skip-tokens', {
      tables: [...SESSION_TABLES, ...APP_TABLES, ...DEVICE_TABLES, ...TEAM_TABLES],
      files: [...SESSION_FILES, ...APP_FILES],
    });
  });

  it('reset --skip-device-details keeps devices whose node was added by a deleted user', async () => {
    await expectReset(
      'reset --skip-device-details',
      {
        tables: [...SESSION_TABLES, ...APP_TABLES, ...TEAM_TABLES, 'ApiToken', 'User'],
        files: [...SESSION_FILES, ...APP_FILES],
      },
      ({ Node: [node] }) => ({ Node: [{ ...node, added_by: null }] }),
    );
  });

  it('reset --skip-apps keeps uploaded apps', async () => {
    await expectReset('reset --skip-apps', {
      tables: [...SESSION_TABLES, ...DEVICE_TABLES, ...TEAM_TABLES, ...USER_TABLES],
      files: SESSION_FILES,
    });
  });

  it('reset --skip-sessions keeps sessions and their recordings', async () => {
    await expectReset('reset --skip-sessions', {
      tables: [...APP_TABLES, ...DEVICE_TABLES, ...TEAM_TABLES, ...USER_TABLES],
      files: APP_FILES,
    });
  });

  for (const command of [
    'reset-sessions-only',
    'reset-preserve-users',
    'reset-preserve-teams',
    'reset --skip-users',
  ]) {
    it(`${command} deletes nothing and explains the setup when there is no database`, () => {
      createFiles();
      const filesBefore = listFiles();

      const { status, output } = run(command);

      expect(status, output).to.equal(1);
      expect(output).to.contain(`There is no database at ${home}/${DATABASE}`);
      expect(output).to.contain('appium plugin run device-farm setup');
      expect(fs.existsSync(path.join(home, DATABASE))).to.equal(false);
      expect(listFiles()).to.have.members(filesBefore);
    });
  }

  for (const { command, missing, change } of [
    {
      command: 'reset-preserve-teams',
      missing: 'table to clear',
      change: 'DROP TABLE "DeviceTags"',
    },
    {
      command: 'reset-sessions-only',
      missing: 'table to keep',
      change: 'DROP TABLE "ApiToken"',
    },
    {
      command: 'reset-sessions-only',
      missing: 'column',
      change: 'ALTER TABLE "AppInformation" DROP COLUMN "appBundleId"',
    },
  ]) {
    it(`${command} deletes nothing when the database is outdated and has no ${missing}`, async () => {
      createFiles();
      await createRows();
      await withDatabase((db) => db.$executeRawUnsafe(change));
      const filesBefore = listFiles();

      const { status, output } = run(command);

      expect(status, output).to.equal(1);
      expect(output).to.contain('is empty or outdated');
      expect(output).to.contain('appium plugin run device-farm setup');
      expect(await withDatabase((db) => db.session.count())).to.equal(1);
      expect(listFiles()).to.have.members(filesBefore);
    });
  }
});
