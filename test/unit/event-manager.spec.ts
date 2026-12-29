import { expect } from 'chai';
import { Request, Response } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import sinon from 'sinon';
import { v4 as uuidv4 } from 'uuid';
import { DEVICE_FARM_CAPABILITIES } from '../../src/CapabilityManager';
import { config } from '../../src/config';
import { DashboardEventManager } from '../../src/dashboard/event-manager';
import { RemoteSession, RemoteSessionOptions } from '../../src/dashboard/sessions/RemoteSession';
import { SESSION_MANAGER } from '../../src/dashboard/sessions/SessionManager';
import { prisma } from '../../src/prisma';

const ELEMENT = { 'element-6066-11e4-a52e-4f735466cecf': '5000' };

// The body Appium sends with a 404 when findElement does not match anything
const NO_SUCH_ELEMENT = JSON.stringify({
  value: {
    error: 'no such element',
    message: 'An element could not be located on the page using the given search parameters.',
    stacktrace: 'NoSuchElementError: An element could not be located on the page',
  },
});

describe('Dashboard event manager', () => {
  const sandbox = sinon.createSandbox();
  const eventManager = new DashboardEventManager();
  let sessionId: string;

  beforeEach(async () => {
    sessionId = uuidv4();
    await prisma.session.create({
      data: {
        id: sessionId,
        desiredCapabilities: '{}',
        sessionCapabilities: '{}',
        nodeId: 'test-node',
        hasLiveVideo: false,
        deviceUdid: 'test-udid',
        devicePlatform: 'android',
        deviceVersion: '14',
      },
    });
  });

  afterEach(async () => {
    sandbox.restore();
    SESSION_MANAGER.removeSession(sessionId);
    await prisma.sessionLog.deleteMany({ where: { sessionId } });
    await prisma.session.delete({ where: { id: sessionId } });
    fs.rmSync(path.join(config.sessionAssetsPath, sessionId), { recursive: true, force: true });
  });

  // Registers the session and returns the stub that stands in for its screenshot request
  function addSession(deviceFarmCapabilities: Record<string, any> = {}) {
    const session = new RemoteSession({
      sessionId,
      deviceFarmCapabilities,
      baseUrl: 'http://127.0.0.1:4723',
    } as RemoteSessionOptions);
    SESSION_MANAGER.addSession(sessionId, session);
    return sandbox
      .stub(session, 'getScreenShot')
      .resolves(Buffer.from('screenshot').toString('base64'));
  }

  // Passes a finished command to the event manager and returns the log entry saved for it
  async function finishCommand(commandName: string, responseBody: string) {
    const request = {
      method: 'POST',
      originalUrl: `/session/${sessionId}/${commandName}`,
      body: {},
    } as Request;
    await eventManager.afterSessionCommand(
      sessionId,
      commandName,
      request,
      {} as Response,
      responseBody,
    );
    return prisma.sessionLog.findFirstOrThrow({ where: { sessionId, commandName } });
  }

  describe('command status', () => {
    it('saves a command that returned a W3C error as failed', async () => {
      addSession();
      const log = await finishCommand('findElement', NO_SUCH_ELEMENT);
      expect(log.isSuccess).to.equal(false);
      expect(log.response).to.equal(NO_SUCH_ELEMENT);
    });

    it('saves a command that returned an error outside of the value as failed', async () => {
      addSession();
      const log = await finishCommand('findElement', JSON.stringify({ error: 'unknown error' }));
      expect(log.isSuccess).to.equal(false);
    });

    const successfulResponses: Record<string, string> = {
      'a null value': JSON.stringify({ value: null }),
      'a string value': JSON.stringify({ value: 'error' }),
      'a number value': JSON.stringify({ value: 0 }),
      'a boolean value': JSON.stringify({ value: false }),
      'an array value': JSON.stringify({ value: [ELEMENT] }),
      'an object value': JSON.stringify({ value: ELEMENT }),
      'an object value whose error is not a string': JSON.stringify({ value: { error: null } }),
      'an empty body': '',
      'a body that is not JSON': 'error',
    };

    Object.entries(successfulResponses).forEach(([description, responseBody]) => {
      it(`saves a command that returned ${description} as successful`, async () => {
        addSession();
        const log = await finishCommand('execute', responseBody);
        expect(log.isSuccess).to.equal(true);
      });
    });
  });

  describe('screenshotOnFailure', () => {
    it('takes a screenshot only for the command that failed', async () => {
      const getScreenShot = addSession({ [DEVICE_FARM_CAPABILITIES.SCREENSHOT_ON_FAILURE]: true });

      const successfulLog = await finishCommand('click', JSON.stringify({ value: null }));
      expect(getScreenShot.callCount).to.equal(0);
      expect(successfulLog.screenshot).to.equal(null);

      const failedLog = await finishCommand('findElement', NO_SUCH_ELEMENT);
      expect(getScreenShot.callCount).to.equal(1);
      expect(failedLog.screenshot).to.match(new RegExp(`^${sessionId}.+\\.jpg$`));
    });

    it('does not take a screenshot for a failed command when it is off', async () => {
      const getScreenShot = addSession();
      const log = await finishCommand('findElement', NO_SUCH_ELEMENT);
      expect(getScreenShot.callCount).to.equal(0);
      expect(log.screenshot).to.equal(null);
    });
  });
});
