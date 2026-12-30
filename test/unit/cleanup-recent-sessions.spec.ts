import { expect } from 'chai';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sinon from 'sinon';
import { v4 as uuidv4 } from 'uuid';
import { config } from '../../src/config';
import { cleanupBuilds } from '../../src/dashboard/router';
import { prisma } from '../../src/prisma';

describe('Cleanup of builds with recent sessions', () => {
  const sandbox = sinon.createSandbox();
  let assets: string;

  async function deleteAll() {
    await prisma.sessionLog.deleteMany();
    await prisma.testEventJournal.deleteMany();
    await prisma.session.deleteMany();
    await prisma.build.deleteMany();
  }

  beforeEach(async () => {
    await deleteAll();
    assets = fs.mkdtempSync(path.join(os.tmpdir(), 'device-farm-sessions-'));
    sandbox.stub(config, 'sessionAssetsPath').value(assets);
  });

  afterEach(async () => {
    sandbox.restore();
    fs.rmSync(assets, { recursive: true, force: true });
    await deleteAll();
  });

  function daysAgo(days: number) {
    return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  }

  async function createBuild(daysOld: number) {
    const build = await prisma.build.create({ data: { name: 'any', createdAt: daysAgo(daysOld) } });
    return build.id;
  }

  /** Creates a session with a log, a test event and a file */
  async function createSession(buildId: string | null, daysOld: number) {
    const id = uuidv4();
    await prisma.session.create({
      data: {
        id,
        buildId,
        createdAt: daysAgo(daysOld),
        desiredCapabilities: '{}',
        sessionCapabilities: '{}',
        nodeId: 'any',
        hasLiveVideo: false,
        deviceUdid: 'any',
        devicePlatform: 'android',
        deviceVersion: '16',
      },
    });
    await prisma.sessionLog.create({
      data: { sessionId: id, url: '/any', method: 'POST', title: 'any', response: '{}' },
    });
    await prisma.testEventJournal.create({
      data: {
        session_id: id,
        event_uuid: uuidv4(),
        event_type: 'test',
        event_sub_type: 'test',
        name: 'any',
        scopes: '[]',
        file: 'any',
      },
    });
    fs.mkdirSync(path.join(assets, id));
    return id;
  }

  async function cleanup() {
    const req = { body: { retentionDays: 5 } } as any;
    const res = { status: sinon.stub().returnsThis(), json: sinon.stub() } as any;
    await cleanupBuilds(req, res);
    return res.json.firstCall.args[0];
  }

  async function expectSessions(ids: string[]) {
    const sessions = await prisma.session.findMany();
    const logs = await prisma.sessionLog.findMany();
    const events = await prisma.testEventJournal.findMany();
    expect(sessions.map(({ id }) => id)).to.have.members(ids);
    expect(logs.map(({ sessionId }) => sessionId)).to.have.members(ids);
    expect(events.map((event) => event.session_id)).to.have.members(ids);
    expect(fs.readdirSync(assets)).to.have.members(ids);
  }

  it('should keep recent sessions of an old build and delete its old ones', async () => {
    const build = await createBuild(60);
    await createSession(build, 60);
    await createSession(build, 7);
    const recent = [await createSession(build, 1), await createSession(build, 0)];

    expect(await cleanup()).to.deep.equal({
      message: 'Cleanup completed',
      deletedBuilds: 0,
      deletedSessions: 2,
      deletedSessionLogs: 2,
      deletedTestEventJournals: 2,
    });
    await expectSessions(recent);
    expect(await prisma.build.count({ where: { id: build } })).to.equal(1);
  });

  it('should delete an old build without recent sessions', async () => {
    await createSession(await createBuild(60), 7);
    await createBuild(60);
    const used = await createBuild(60);
    const recent = await createBuild(1);
    // Sessions do not need to have a build
    const others = [
      await createSession(used, 0),
      await createSession(recent, 1),
      await createSession(null, 60),
    ];

    expect(await cleanup()).to.include({ deletedBuilds: 2, deletedSessions: 1 });

    await expectSessions(others);
    const builds = await prisma.build.findMany();
    expect(builds.map(({ id }) => id)).to.have.members([used, recent]);
  });
});
