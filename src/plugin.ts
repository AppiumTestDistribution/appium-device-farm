/* eslint-disable no-prototype-builtins */
import { BasePlugin } from 'appium/plugin';
import AsyncLock from 'async-lock';
import axios, { AxiosError } from 'axios';
import { HttpProxyAgent } from 'http-proxy-agent';
import { HttpsProxyAgent } from 'https-proxy-agent';
import 'reflect-metadata';
import { Container } from 'typedi';
import { createRouter } from './app';
import commands from './commands/index';
import {
  getDevice,
  unblockDevice,
  unblockDeviceMatchingFilter,
  updatedAllocatedDevice,
} from './data-service/device-service';
import {
  addNewPendingSession,
  removePendingSession,
} from './data-service/pending-sessions-service';
import { AndroidDeviceManager, DeviceFarmManager, IOSDeviceManager } from './device-managers';
import ChromeDriverManager from './device-managers/ChromeDriverManager';
import {
  allocateDeviceForSession,
  getDeviceAvailabilityTimeout,
  initializeStorage,
  removeStaleDevices,
  setupCronCheckStaleDevices,
  setupCronCleanPendingSessions,
  setupCronReleaseBlockedDevices,
  setupCronUpdateDeviceList,
  updateDeviceList,
} from './device-utils';
import {
  hasCloudArgument,
  isCorsEnabled,
  isDeviceFarmRunning,
  nodeUrl,
  stripAppiumPrefixes,
} from './helpers';
import { Dashboard } from './dashboard';
import { IDevice } from './interfaces/IDevice';
import {
  CreateSessionResponseInternal,
  ISessionCapability,
  W3CNewSessionResponse,
  W3CNewSessionResponseError,
} from './interfaces/ISessionCapability';
import log from './logger';
import {
  addProxyHandler,
  registerProxyMiddlware,
  sessionRequestMap,
} from './proxy/wd-command-proxy';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore
import { PluginConfig, ServerArgs } from '@appium/types';
import http from 'http';
import * as https from 'https';
import _ from 'lodash';
import { DeviceFarmApiClient } from './api-client';
import { getDeviceFarmCapabilities } from './CapabilityManager';
import { config, config as pluginConfig } from './config';
import { ATDRepository } from './data-service/db';
import { NodeService } from './data-service/node-service';
import { addCLIArgs } from './data-service/pluginArgs';
import debugLog from './debugLog';
import NodeDevices from './device-managers/NodeDevices';
import Cloud from './enums/Cloud';
import SessionType from './enums/SessionType';
import { AfterSessionDeletedEvent } from './events/after-session-deleted-event';
import { BeforeSessionCreatedEvent } from './events/before-session-create-event';
import { SessionCreatedEvent } from './events/session-created-event';
import { UnexpectedServerShutdownEvent } from './events/unexpected-server-shutdown-event';
import { getFreePort, releasePorts } from './helpers';
import { IDeviceFilterOptions } from './interfaces/IDeviceFilterOptions';
import { DefaultPluginArgs, IPluginArgs } from './interfaces/IPluginArgs';
import { DEVICE_CONNECTIONS_FACTORY } from './iProxy';
import EventBus from './notifier/event-bus';
import {
  generateTokenForNode,
  getUserFromCapabilities,
  sanitizeSessionCapabilities,
} from './utils/auth';
import { enhancedADBManager } from './utils/enhanced-adb-manager';
import { runInSessionQueue } from './utils/session-queue';
import { NodeHealthMonitor } from './utils/node-heath-monitor';
import { getLocalIPv4Address } from './utils/network';

const commandsQueueGuard = new AsyncLock();
const NODE_HEALTH_MONITOR_INTERVAL = 1000 * 30; // 30 seconds

const DEVICE_MANAGER_LOCK_NAME = 'DeviceManager';
let platform: any;
let androidDeviceType: any;
let iosDeviceType: any;
let hasEmulators: any;
let proxy: any;
let dashboard: Dashboard;
class DevicePlugin extends BasePlugin {
  static nodeBasePath = '';
  private pluginArgs: IPluginArgs = Object.assign({}, DefaultPluginArgs);
  public static NODE_ID: string;
  public static IS_HUB = false;
  private static httpServer: any;
  public static adbInstance: any;
  public static serverUrl: string;
  public static serverArgs: Record<string, any>;
  public static apiClient: DeviceFarmApiClient;

  constructor(pluginName: string, cliArgs: any, driverId?: string | null) {
    super(pluginName, cliArgs, driverId);
    // here, CLI Args are already pluginArgs. Different case for updateServer
    log.debug(`📱 Plugin Args: ${JSON.stringify(cliArgs)}`);
    // plugin args will assign undefined value as well for bindHostOrIp
    this.pluginArgs = Object.assign({}, DefaultPluginArgs, cliArgs as unknown as IPluginArgs);
    // not pretty but will do for now
    if (this.pluginArgs.bindHostOrIp === undefined) {
      this.pluginArgs.bindHostOrIp = getLocalIPv4Address();
    }
  }

  async onUnexpectedShutdown(driver: any, cause: any) {
    const deviceFilter = {
      session_id: driver.sessionId ? driver.sessionId : undefined,
      udid: driver.caps && driver.caps.udid ? driver.caps.udid : undefined,
    } as unknown as IDeviceFilterOptions;

    if (this.pluginArgs.hub !== undefined) {
      // send unblock request to hub. Should we unblock the whole devices from this node?
      await new NodeDevices(this.pluginArgs.hub).unblockDevice(deviceFilter);
    } else {
      await unblockDeviceMatchingFilter(deviceFilter);
    }

    log.info(
      `Unblocking device mapped with filter ${JSON.stringify(
        deviceFilter,
      )} onUnexpectedShutdown from server`,
    );
    await EventBus.fire(new UnexpectedServerShutdownEvent({ driver }));
  }

  public static async updateServer(
    expressApp: any,
    httpServer: any,
    cliArgs: ServerArgs,
  ): Promise<void> {
    config.goIOSTunnelInfoPort = await getFreePort();
    DevicePlugin.httpServer = httpServer;

    log.debug(`📱 Update server with CLI Args: ${JSON.stringify(cliArgs)}`);
    DevicePlugin.serverArgs = cliArgs;
    const pluginConfigs = cliArgs.plugin as PluginConfig;
    let pluginArgs: IPluginArgs;
    if (pluginConfigs['device-farm'] !== undefined) {
      pluginArgs = Object.assign(
        {},
        DefaultPluginArgs,
        pluginConfigs['device-farm'] as unknown as IPluginArgs,
      );
    } else {
      pluginArgs = Object.assign({}, DefaultPluginArgs);
    }
    if (
      (pluginArgs.platform.toLowerCase() === 'android' ||
        pluginArgs.platform.toLowerCase() == 'both') &&
      !pluginArgs.cloud
    ) {
      DevicePlugin.adbInstance = await enhancedADBManager.initializeLocalADB({
        adbExecTimeout: 60000,
      });
    }
    dashboard = new Dashboard(EventBus, cliArgs, pluginArgs);
    const hubArgument = pluginArgs.hub;
    DevicePlugin.NODE_ID = config.serverMetadata.id;
    DevicePlugin.IS_HUB = !pluginArgs.hub;
    log.info('Cli Args: ' + JSON.stringify(cliArgs));

    DevicePlugin.nodeBasePath = cliArgs.basePath;

    if (pluginArgs.bindHostOrIp === undefined) {
      pluginArgs.bindHostOrIp = getLocalIPv4Address();
    }

    log.debug(`📱 Update server with Plugin Args: ${JSON.stringify(pluginArgs)}`);

    await initializeStorage();
    (await ATDRepository.DeviceModel).removeDataOnly();
    platform = pluginArgs.platform;
    androidDeviceType = pluginArgs.androidDeviceType;
    iosDeviceType = pluginArgs.iosDeviceType;
    if (pluginArgs.proxy !== undefined) {
      log.info(`Adding proxy for axios: ${JSON.stringify(pluginArgs.proxy)}`);
      proxy = pluginArgs.proxy;
    } else {
      log.info('proxy is not required for axios');
    }
    hasEmulators = pluginArgs.emulators && pluginArgs.emulators.length > 0;
    expressApp.use('/device-farm', createRouter(pluginArgs));

    registerProxyMiddlware(httpServer, cliArgs, [
      dashboard.requestInterceptingMiddleware.bind(dashboard),
    ]);

    dashboard.addRoutes(expressApp);

    // Sanitize the status of existing sessions on startup
    const { prisma: prismaClient } = await import('./prisma');
    await prismaClient.session.updateMany({
      data: {
        hasLiveVideo: false,
        status: 'unmarked',
      },
      where: {
        OR: [{ hasLiveVideo: true }, { status: 'running' }],
      },
    });
    if (
      hasEmulators &&
      (pluginArgs.platform.toLowerCase() === 'android' ||
        pluginArgs.platform.toLowerCase() === 'both')
    ) {
      log.info('Emulators will be booted!!');
      const adb = await enhancedADBManager.getLocalADB();
      const array = pluginArgs.emulators || [];
      const promiseArray = array.map(async (arr: any) => {
        await Promise.all([await adb.launchAVD(arr.avdName, arr)]);
      });
      await Promise.all(promiseArray);
    }

    const chromeDriverManager =
      pluginArgs.skipChromeDownload === false ? await ChromeDriverManager.getInstance() : undefined;
    iosDeviceType = DevicePlugin.setIncludeSimulatorState(pluginArgs, iosDeviceType);
    const deviceTypes = { androidDeviceType, iosDeviceType };
    const deviceManager = new DeviceFarmManager(
      platform,
      deviceTypes,
      cliArgs.port,
      pluginArgs,
      DevicePlugin.NODE_ID,
    );
    Container.set(DeviceFarmManager, deviceManager);
    if (chromeDriverManager) Container.set(ChromeDriverManager, chromeDriverManager);

    await addCLIArgs(cliArgs);

    if (hubArgument !== undefined) {
      log.info(`📣📣📣 I'm a node and my hub is ${hubArgument}`);
      DevicePlugin.apiClient = new DeviceFarmApiClient(
        pluginArgs.accessKey!,
        pluginArgs.token!,
        hubArgument,
      );

      const isHubRunning = await isDeviceFarmRunning(hubArgument);
      if (!isHubRunning) {
        throw new Error(
          `🛜 Unable to connect with hub in ${hubArgument}. Make the appium server is up and running.`,
        );
      }

      // Only authenticate if authentication is enabled
      if (pluginArgs.enableAuthentication) {
        try {
          await DevicePlugin.apiClient.authenticate();
        } catch (err) {
          throw new Error(
            '🔐 Authentication error. Invalid accessKey or token. Kindly pass accesskey and token using --plugin-device-farm-access-key and --plugin-device-farm-token arguments',
          );
        }
      }
      // hub may have been restarted, so let's send device list regularly
      await setupCronUpdateDeviceList(
        pluginArgs.bindHostOrIp,
        hubArgument,
        pluginArgs.sendNodeDevicesToHubIntervalMs,
        pluginArgs,
        cliArgs,
      );
    } else {
      DevicePlugin.serverUrl = `http://${pluginArgs.bindHostOrIp}:${cliArgs.port}`;
      await NodeService.register(
        true,
        pluginArgs.nodeName || '',
        DevicePlugin.serverUrl,
        DevicePlugin.NODE_ID,
      );
      await NodeHealthMonitor.getInstance().start(NODE_HEALTH_MONITOR_INTERVAL);
      await updateDeviceList(pluginArgs.bindHostOrIp);
      log.info(`📣📣📣 I'm a hub and I'm listening on ${pluginArgs.bindHostOrIp}:${cliArgs.port}`);
    }

    if (pluginArgs.cloud == undefined) {
      // runAndroidAdbServer();
      // setTimeout(() => {
      //   console.log('Script completed with sleep.');
      // }, 5000);
      // check for stale nodes
      await setupCronCheckStaleDevices(
        pluginArgs.checkStaleDevicesIntervalMs,
        pluginArgs.bindHostOrIp,
      );
      // and release blocked devices
      await setupCronReleaseBlockedDevices(
        pluginArgs.checkBlockedDevicesIntervalMs,
        pluginArgs.newCommandTimeoutSec,
      );
      // and clean up pending sessions
      await setupCronCleanPendingSessions(
        pluginArgs.checkBlockedDevicesIntervalMs,
        pluginArgs.deviceAvailabilityTimeoutMs + 10000,
      );
      // unblock all devices on node/hub restart
      await unblockDeviceMatchingFilter({});

      // remove stale devices
      await removeStaleDevices(pluginArgs.bindHostOrIp);
    } else {
      log.info('📣📣📣 Cloud runner sessions dont require constant device checks');
    }
    log.info(
      `📣📣📣 Device Farm Plugin will be served at 🔗 http://${pluginArgs.bindHostOrIp}:${cliArgs.port}/device-farm with id ${DevicePlugin.NODE_ID}`,
    );
    if (DevicePlugin.IS_HUB && !isCorsEnabled(cliArgs)) {
      log.warn(
        'The dashboard is read-only because Appium rejects browser requests that change data. ' +
          'Start the server with --allow-insecure="*:cors" to log in, upload apps or manage devices from it.',
      );
    }
  }

  private static setIncludeSimulatorState(pluginArgs: IPluginArgs, deviceTypes: string) {
    if (hasCloudArgument(pluginArgs)) {
      deviceTypes = 'real';
      log.info('ℹ️ Skipping Simulators as per the configuration ℹ️');
    }
    return deviceTypes;
  }

  getLockName(caps: Record<string, any>) {
    const keys = ['platformName', 'appium:platformVersion', 'appium:udids'];
    return keys
      .filter((key) => !!caps[key])
      .reduce((acc, key) => acc + caps[key], DEVICE_MANAGER_LOCK_NAME)
      .toLowerCase()
      .split('')
      .sort()
      .join('');
  }

  async createSession(next: () => any, driver: any, caps: ISessionCapability) {
    log.debug(`📱 pluginArgs: ${JSON.stringify(this.pluginArgs)}`);
    log.debug(`Receiving session request at host: ${this.pluginArgs.bindHostOrIp}`);
    const {
      alwaysMatch: requiredCaps = {}, // If 'requiredCaps' is undefined, set it to an empty JSON object (#2.1)
      firstMatch: allFirstMatchCaps = [{}], // If 'firstMatch' is undefined set it to a singleton list with one empty object (#3.1)
    } = caps;
    const pendingSessionId = requiredCaps['appium:requestId'];
    delete requiredCaps['appium:requestId'];
    log.debug(`📱 Creating temporary session capability_id: ${pendingSessionId}`);

    stripAppiumPrefixes(requiredCaps);
    stripAppiumPrefixes(allFirstMatchCaps);
    const mergedCapabilites = Object.assign({}, caps.firstMatch[0], caps.alwaysMatch);
    log.info(`Merged Capabilities: ${JSON.stringify(mergedCapabilites, null, 2)}`);
    const requestedAt = new Date().getTime();
    await addNewPendingSession({
      ...Object.assign({}, caps.firstMatch[0], caps.alwaysMatch),
      capability_id: pendingSessionId,
      // mark the insertion date
      createdAt: requestedAt,
    });

    /**
     *  Wait untill a free device is available for the given capabilities
     */
    console.log(`Acquiring Lock with name ${this.getLockName(mergedCapabilites)}`);
    let device: IDevice;
    try {
      device = await runInSessionQueue(commandsQueueGuard, this.getLockName(mergedCapabilites), {
        requestId: pendingSessionId,
        requestedAt,
        timeoutMs: getDeviceAvailabilityTimeout(caps, this.pluginArgs.deviceAvailabilityTimeoutMs),
        checkIntervalMs: this.pluginArgs.deviceAvailabilityQueryIntervalMs,
        isClientConnected: () => sessionRequestMap.has(pendingSessionId),
        run: () =>
          allocateDeviceForSession(
            pendingSessionId,
            caps,
            this.pluginArgs.deviceAvailabilityTimeoutMs,
            this.pluginArgs.deviceAvailabilityQueryIntervalMs,
            this.pluginArgs,
            requestedAt,
          ),
      });
    } catch (err) {
      await removePendingSession(pendingSessionId);
      throw err;
    }

    let session: CreateSessionResponseInternal | W3CNewSessionResponseError | Error;
    const isRemoteOrCloudSession = !device.nodeId || device.nodeId !== DevicePlugin.NODE_ID;

    log.debug(
      `device.host: ${device.host} and pluginArgs.bindHostOrIp: ${this.pluginArgs.bindHostOrIp}`,
    );
    // if device is not on the same node, forward the session request. Unless hub is not defined then create session on the same node
    if (isRemoteOrCloudSession) {
      log.debug(`📱${pendingSessionId} --- Forwarding session request to ${device.host}`);
      caps['pendingSessionId'] = pendingSessionId;
      session = await this.forwardSessionRequest(device, caps, mergedCapabilites);
      debugLog(`📱${pendingSessionId} --- Forwarded session response: ${JSON.stringify(session)}`);
    } else {
      log.debug('📱 Creating session on the same node');
      const sessionType = device.cloud
        ? SessionType.CLOUD
        : device.nodeId !== DevicePlugin.NODE_ID
          ? SessionType.REMOTE
          : SessionType.LOCAL;
      await EventBus.fire(
        new BeforeSessionCreatedEvent({ device, sessionType: sessionType, caps }),
      );

      session = await next();

      if (
        device.platform === 'ios' &&
        device.realDevice &&
        device.nodeId === DevicePlugin.NODE_ID
      ) {
        log.info(`📱 Forwarding ios port to real device ${device.udid} for MJPEG streaming`);
        try {
          await DEVICE_CONNECTIONS_FACTORY.requestConnection(device.udid, device.mjpegServerPort, {
            usePortForwarding: true,
            devicePort: device.mjpegServerPort,
          });
        } catch (err) {
          /* Not required for now as the port forwarding is handled by xcuitest river itself */
          log.warn(`Error while forwarding ios port to real device ${device.udid}. Error: ${err}`);
        }
      }

      debugLog(`📱 Session response: ${JSON.stringify(session)}`);
    }

    // non-forwarded session can also be an error
    log.debug(`📱 ${pendingSessionId} Session response: `, JSON.stringify(session));

    log.debug(`📱 Removing pending session with capability_id: ${pendingSessionId}`);
    await removePendingSession(pendingSessionId);

    // Do we have valid session response?
    if (this.isCreateSessionResponseInternal(session)) {
      log.debug(`${pendingSessionId} 📱 Session response is CreateSessionResponseInternal`);

      sanitizeSessionCapabilities(session.value[1]);
      const sessionId = (session as CreateSessionResponseInternal).value[0];
      const sessionResponse = (session as CreateSessionResponseInternal).value[1];
      const deviceFarmCapabilities = getDeviceFarmCapabilities(caps);
      log.info(
        `📱 ${pendingSessionId} ----- Device UDID ${device.udid} blocked for session ${sessionId}`,
      );
      const user =
        DevicePlugin.IS_HUB && this.pluginArgs.enableAuthentication
          ? await getUserFromCapabilities(mergedCapabilites)
          : null;
      await updatedAllocatedDevice(device, {
        busy: true,
        session_id: sessionId,
        lastCmdExecutedAt: new Date().getTime(),
        sessionStartTime: new Date().getTime(),
        sessionResponse: sessionResponse,
        mjpegServerPort: sessionResponse.mjpegServerPort,
        activeUser: user
          ? {
              id: user.id,
              firstname: user.firstname,
              lastname: user.lastname,
            }
          : undefined,
        deviceFarmCapabilities,
      });
      if (isRemoteOrCloudSession) {
        addProxyHandler(sessionId, device.host);
      }

      const isManualSession = mergedCapabilites['df:skipReport'];

      if (!isManualSession) {
        await EventBus.fire(
          new SessionCreatedEvent({
            sessionId,
            device,
            sessionResponse,
            deviceFarmCapabilities,
            pluginNodeId: DevicePlugin.NODE_ID,
            driver: driver,
            adb: DevicePlugin.adbInstance,
          }),
        );
      } else {
        log.info('Skipping dashboard report');
      }
      log.info(
        `${pendingSessionId} 📱 Updating Device ${device.udid} with session ID ${sessionId}`,
      );
      if (device.platform.toLowerCase() === 'ios' && !isRemoteOrCloudSession) {
        // eslint-disable-next-line @typescript-eslint/ban-ts-comment
        // @ts-ignore
        const sessionDriver = driver.sessions[sessionId].proxydriver || driver.sessions[sessionId];
        const wda = sessionDriver.wda.jwproxy;
        const proxiedInfo = {
          proxyUrl: `${wda.scheme}://${wda.server}:${wda.port}`,
          proxySessionId: wda.sessionId,
          sessionId: sessionId,
        };
        await updatedAllocatedDevice(device, proxiedInfo);
        if (this.pluginArgs.hub !== undefined) {
          const node = new NodeDevices(this.pluginArgs.hub);
          await node.updateDeviceInfoToHub(device.udid, proxiedInfo);
        }
      }
    } else {
      await unblockDevice(device.udid, device.host);
      log.info(
        `${pendingSessionId} 📱 Device UDID ${device.udid} unblocked. Reason: Failed to create session`,
      );
      this.throwProperError(session, device.host);
    }
    debugLog(`${pendingSessionId} 📱 Returning session: ${JSON.stringify(session)}`);
    // Appium only unwraps the response envelopes that it created itself, and a session forwarded to
    // another node is not one of them. Return the bare value, Appium wraps it again.
    return (session as CreateSessionResponseInternal).value;
  }

  throwProperError(session: any, host: string) {
    debugLog(`Inside throwProperError: ${JSON.stringify(session)}`);
    if (session instanceof Error) {
      throw session;
    } else if (session.hasOwnProperty('error')) {
      const errorMessage = (session as W3CNewSessionResponseError).error;
      if (errorMessage) {
        throw new Error(errorMessage);
      } else {
        throw new Error(
          `Unknown error while creating session: ${JSON.stringify(
            session,
          )}. \nBetter look at appium log on the node: ${host}`,
        );
      }
    } else {
      throw new Error(
        `Unknown error while creating session: ${JSON.stringify(
          session,
        )}. \nBetter look at appium log on the node: ${host}`,
      );
    }
  }

  // type guard for CreateSessionResponseInternal
  private isCreateSessionResponseInternal(
    something: any,
  ): something is CreateSessionResponseInternal {
    return (
      something.hasOwnProperty('value') &&
      something.value.length === 3 &&
      something.value[0] &&
      something.value[1] &&
      something.value[2]
    );
  }

  private async forwardSessionRequest(
    device: IDevice,
    caps: ISessionCapability,
    mergedCapabilites: Record<string, string>,
  ): Promise<CreateSessionResponseInternal | Error> {
    const remoteUrl = `${nodeUrl(device, DevicePlugin.nodeBasePath)}/session`;
    const capabilitiesToCreateSession = { capabilities: caps };
    if (device.hasOwnProperty('cloud') && device.cloud.toLowerCase() === Cloud.LAMBDATEST) {
      if (
        capabilitiesToCreateSession.capabilities.alwaysMatch &&
        Object.keys(capabilitiesToCreateSession.capabilities.alwaysMatch).length == 0
      ) {
        delete capabilitiesToCreateSession.capabilities.alwaysMatch;
      }
      if (
        capabilitiesToCreateSession.capabilities.firstMatch &&
        _.isArray(capabilitiesToCreateSession.capabilities.firstMatch) &&
        (!capabilitiesToCreateSession.capabilities.firstMatch.length ||
          capabilitiesToCreateSession.capabilities.firstMatch.every(
            (m) => Object.keys(m).length == 0,
          ))
      ) {
        // eslint-disable-next-line @typescript-eslint/ban-ts-comment
        //@ts-ignore
        delete capabilitiesToCreateSession.capabilities.firstMatch;
      }
    } else {
      let jwt = '';
      if (this.pluginArgs.enableAuthentication) {
        const user = await getUserFromCapabilities(mergedCapabilites);
        if (user) {
          jwt = await generateTokenForNode(device.nodeId!, user.id);
        }
      }
      if (capabilitiesToCreateSession.capabilities.alwaysMatch) {
        capabilitiesToCreateSession.capabilities.alwaysMatch['df:udid'] = device.udid;
        if (jwt) {
          capabilitiesToCreateSession.capabilities.alwaysMatch['df:jwt'] = jwt;
        }
      } else {
        capabilitiesToCreateSession.capabilities.firstMatch[0]['df:udid'] = device.udid;
        if (jwt) {
          capabilitiesToCreateSession.capabilities.firstMatch[0]['df:jwt'] = jwt;
        }
      }
    }

    log.info(
      `Creating session with desiredCapabilities: "${JSON.stringify(capabilitiesToCreateSession)}"`,
    );

    const config: any = {
      method: 'post',
      url: remoteUrl,
      timeout: this.pluginArgs.remoteConnectionTimeout,
      httpAgent: new http.Agent({
        keepAlive: true,
        keepAliveMsecs: 120000,
      }),
      httpsAgent: new https.Agent({
        rejectUnauthorized: false,
        keepAlive: true,
        keepAliveMsecs: 120000,
      }),
      headers: {
        'Content-Type': 'application/json',
      },
      data: capabilitiesToCreateSession,
    };

    //log.info(`Add proxy to axios config only if it is set: ${JSON.stringify(proxy)}`);
    if (proxy != undefined) {
      log.info(`Added proxy to axios config: ${JSON.stringify(proxy)}`);
      config.httpsAgent = new HttpsProxyAgent(proxy);
      config.httpAgent = new HttpProxyAgent(proxy);
      config.proxy = false;
    }

    log.info(`With axios config: "${JSON.stringify(config)}"`);
    const createdSession: W3CNewSessionResponse | Error = await this.invokeSessionRequest(config);
    debugLog(`📱 Session Creation response: ${JSON.stringify(createdSession)}`);
    if (createdSession instanceof Error) {
      return createdSession;
    } else {
      return {
        protocol: 'W3C',
        value: [createdSession.value.sessionId, createdSession.value.capabilities, 'W3C'],
      };
    }
  }

  async invokeSessionRequest(config: any): Promise<W3CNewSessionResponse | Error> {
    let sessionDetails: W3CNewSessionResponse | null = null;
    let errorMessage: string | null = null;
    try {
      const response = await axios(config);
      log.debug('remote node response', JSON.stringify(response.data));

      // Appium endpoint returns session details w3c format: https://github.com/jlipps/simple-wd-spec?tab=readme-ov-file#new-session
      sessionDetails = response.data as unknown as W3CNewSessionResponse;

      // check if we have error in response by checking sessionDetails.value type
      if ('error' in sessionDetails.value) {
        log.error(`Error while creating session: ${sessionDetails.value.error}`);
        errorMessage = sessionDetails.value.error as string;
      }
    } catch (error: AxiosError<any> | any) {
      log.debug(`Received error from remote node: ${JSON.stringify(error)}`);
      if (error instanceof AxiosError) {
        errorMessage = JSON.stringify(error.response?.data);
      } else {
        errorMessage = error;
      }
    }

    // Actually errorMessage will be empty when axios is getting peer connection error/disconnected.
    // So, let's invert the situation and return error when sessionDetails is null
    if (_.isNil(sessionDetails)) {
      log.error(`Error while creating session: ${errorMessage}`);
      if (_.isNil(errorMessage)) {
        errorMessage = 'Unknown error while creating session';
      }
      return new Error(errorMessage);
    } else {
      log.debug(
        `📱 Session received with details: ${JSON.stringify(
          !sessionDetails ? {} : sessionDetails,
        )}`,
      );

      if (this.isW3CNewSessionResponse(sessionDetails)) {
        return sessionDetails as W3CNewSessionResponse;
      } else {
        return new Error(`Unknown error while creating session: ${JSON.stringify(sessionDetails)}`);
      }
    }
  }

  private isW3CNewSessionResponse(something: any): something is W3CNewSessionResponse {
    return (
      something.hasOwnProperty('value') &&
      something.value.hasOwnProperty('sessionId') &&
      something.value.hasOwnProperty('capabilities')
    );
  }

  async deleteSession(next: () => any, driver: any, sessionId: any) {
    const device = await getDevice({
      session_id: sessionId,
    });

    // Collect all ports used by the device and release them
    const portsToRelease: (number | undefined | null)[] = [];

    // Ports from device object
    if (device) {
      // iOS ports
      if (device.wdaLocalPort) portsToRelease.push(device.wdaLocalPort);
      if (device.mjpegServerPort) portsToRelease.push(device.mjpegServerPort);
      if (device.goIOSAgentPort) portsToRelease.push(device.goIOSAgentPort);

      // Android ports (stored on device if available)
      if (device.systemPort) portsToRelease.push(device.systemPort);
      if (device.adbPort) portsToRelease.push(device.adbPort);

      // Ports from sessionResponse capabilities (Android and iOS)
      // sessionResponse contains the capabilities returned from Appium
      if (device.sessionResponse) {
        const sessionResponse = device.sessionResponse;
        // Check for ports with appium: prefix
        const capabilities = sessionResponse.capabilities || sessionResponse;

        // Android ports
        const systemPort = capabilities['appium:systemPort'] || capabilities.systemPort;
        const chromeDriverPort =
          capabilities['appium:chromeDriverPort'] || capabilities.chromeDriverPort;
        const flutterSystemPort =
          capabilities['appium:flutterSystemPort'] || capabilities.flutterSystemPort;

        // iOS ports
        const wdaLocalPort = capabilities['appium:wdaLocalPort'] || capabilities.wdaLocalPort;

        // Common ports
        const mjpegServerPort =
          capabilities['appium:mjpegServerPort'] || capabilities.mjpegServerPort;

        if (systemPort) portsToRelease.push(systemPort);
        if (chromeDriverPort) portsToRelease.push(chromeDriverPort);
        if (flutterSystemPort) portsToRelease.push(flutterSystemPort);
        if (wdaLocalPort) portsToRelease.push(wdaLocalPort);
        if (mjpegServerPort) portsToRelease.push(mjpegServerPort);
      }
    }

    await unblockDeviceMatchingFilter({ session_id: sessionId });
    log.info(`📱 Unblocking the device that is blocked for session ${sessionId}`);
    const res = await next();
    await EventBus.fire(new AfterSessionDeletedEvent({ sessionId: sessionId, device: device }));
    if (device?.platform === 'ios' && device.realDevice) {
      try {
        await DEVICE_CONNECTIONS_FACTORY.releaseConnection(device.udid);
      } catch (err) {
        log.warn(`Error while releasing connection for device ${device.udid}. Error: ${err}`);
      }
    }

    if (device) {
      log.info(`📱 Cleanup: Device found: ${device.udid}`);
      const deviceFarmManager = Container.get(DeviceFarmManager);
      const deviceManagers = await deviceFarmManager.deviceInstances();
      log.info(
        `📱 Cleanup: Loaded managers: ${deviceManagers.map((m) => m.constructor.name).join(', ')}`,
      );

      if (device.platform.toLowerCase() === 'android') {
        const androidApps =
          device.deviceFarmCapabilities?.androidCleanUpApps || this.pluginArgs.androidCleanUpApps;
        log.info(`📱 Cleanup: Android apps to cleanup: ${JSON.stringify(androidApps)}`);
        if (androidApps && androidApps.length > 0) {
          const androidManager = deviceManagers.find((m) => m instanceof AndroidDeviceManager);
          if (androidManager) {
            if (androidManager.uninstallApp) {
              for (const app of androidApps) {
                await androidManager.uninstallApp(device, app);
              }
            }
          } else {
            log.warn(`📱 Cleanup: AndroidManager not found in device managers.`);
          }
        }
      } else if (device.platform.toLowerCase() === 'ios') {
        const iosApps =
          device.deviceFarmCapabilities?.iosCleanUpApps || this.pluginArgs.iosCleanUpApps;
        log.info(`📱 Cleanup: iOS apps to cleanup: ${JSON.stringify(iosApps)}`);
        if (iosApps && iosApps.length > 0) {
          const iosManager = deviceManagers.find((m) => m instanceof IOSDeviceManager);
          if (iosManager) {
            if (iosManager.uninstallApp) {
              for (const app of iosApps) {
                await iosManager.uninstallApp(device, app);
              }
            }
          } else {
            log.warn(`📱 Cleanup: IOSDeviceManager not found in device managers.`);
          }
        }
      }
    } else {
      log.info(`📱 Cleanup: No device found for session ${sessionId}`);
    }

    // Release all collected ports
    const validPorts = portsToRelease.filter((p) => p !== null && p !== undefined);
    if (validPorts.length > 0) {
      releasePorts(validPorts);
      log.info(
        `📱 Released ${validPorts.length} port(s) for session ${sessionId}: ${validPorts.join(', ')}`,
      );
    }

    return res;
  }
}

Object.assign(DevicePlugin.prototype, commands);
export { DevicePlugin };
