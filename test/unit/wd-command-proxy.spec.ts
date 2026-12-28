import axios from 'axios';
import { expect } from 'chai';
import express from 'express';
import http from 'http';
import { AddressInfo } from 'net';
import {
  addProxyHandler,
  registerProxyMiddlware,
  removeProxyHandler,
} from '../../src/proxy/wd-command-proxy';

describe('Webdriver command proxy', () => {
  const REMOTE_SESSION = 'remote-session';
  const servers: http.Server[] = [];
  let appiumUrl: string;

  async function startServer(app: express.Express) {
    const server = http.createServer(app);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  function appWithSessionRoute(name: string) {
    const app = express();
    app.use(express.json());
    const frontRouter = express.Router();
    app.use(frontRouter);
    app.all('/session/:sessionId/url', (req, res) => {
      res.json({ handledBy: name, body: req.body });
    });
    return { app, frontRouter };
  }

  before(async () => {
    // Same layout as the Appium server: the front router comes before the command routes.
    const { app, frontRouter } = appWithSessionRoute('appium');
    registerProxyMiddlware({ frontRouter }, { basePath: '' }, []);
    appiumUrl = await startServer(app);
    addProxyHandler(REMOTE_SESSION, await startServer(appWithSessionRoute('node').app));
  });

  after(() => {
    removeProxyHandler(REMOTE_SESSION);
    servers.forEach((server) => {
      server.closeAllConnections();
      server.close();
    });
  });

  it('forwards a command of a remote session, although Appium has a route for it', async () => {
    const { data } = await axios.post(`${appiumUrl}/session/${REMOTE_SESSION}/url`, { url: 'x' });
    expect(data).to.deep.equal({ handledBy: 'node', body: { url: 'x' } });
  });

  it('leaves a command of a local session to Appium', async () => {
    const { data } = await axios.post(`${appiumUrl}/session/local-session/url`, { url: 'x' });
    expect(data).to.deep.equal({ handledBy: 'appium', body: { url: 'x' } });
  });

  it('leaves an internal command to Appium', async () => {
    const { data } = await axios.get(`${appiumUrl}/wd-internal/session/${REMOTE_SESSION}/url`);
    expect(data.handledBy).to.equal('appium');
  });
});
