import asyncWait from 'async-wait-until';
import express from 'express';
import { AddressInfo } from 'net';
import { createRouter } from '../../../src/app';
import { userService } from '../../../src/auth/services/user.service';
import { Dashboard } from '../../../src/dashboard';
import { DefaultPluginArgs } from '../../../src/interfaces/IPluginArgs';
import EventBus from '../../../src/notifier/event-bus';

/**
 * Serves the routes of the plugin like `DevicePlugin.updateServer` does, only without Appium. It is
 * started as a separate process, because HOME and DEVICE_FARM_HOME are read once, while it loads.
 */
const app = express();
app.use(express.json());
app.use('/device-farm', createRouter(DefaultPluginArgs));
new Dashboard(EventBus, {} as any, DefaultPluginArgs).addRoutes(app);

const server = app.listen(0, '127.0.0.1', async () => {
  // The default user is added in the background, some requests are refused until then
  await asyncWait(() => userService.getDefaultUser());
  process.send!((server.address() as AddressInfo).port);
});
