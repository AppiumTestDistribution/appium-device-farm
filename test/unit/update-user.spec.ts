import axios from 'axios';
import { expect } from 'chai';
import express from 'express';
import http from 'http';
import { AddressInfo } from 'net';
import sinon from 'sinon';
import { v4 as uuidv4 } from 'uuid';
import { getUsersRoutes } from '../../src/auth/routers/users.router';
import { userService } from '../../src/auth/services/user.service';
import { DefaultPluginArgs } from '../../src/interfaces/IPluginArgs';
import { prisma } from '../../src/prisma';

describe('Updating a user', () => {
  const OLD_NAME = { firstname: 'Old', lastname: 'Name' };
  const NEW_NAME = { firstname: 'Ada', lastname: 'Lovelace' };
  const sandbox = sinon.createSandbox();
  let server: http.Server;
  let userIds: string[];

  before(async () => {
    const app = express();
    app.use(express.json());
    app.use('/users', getUsersRoutes({ ...DefaultPluginArgs, enableAuthentication: true }));
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
  });

  after(() => {
    server.close();
  });

  beforeEach(() => {
    userIds = [];
  });

  afterEach(async () => {
    sandbox.restore();
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
  });

  /** Adds a user who is logged in and can send updates */
  async function addUser(role: string) {
    const login = { username: uuidv4(), password: 'old password' };
    const { id } = await userService.createUser({ ...login, ...OLD_NAME, role });
    userIds.push(id);
    const { token } = await userService.login(login.username, login.password);
    const { port } = server.address() as AddressInfo;

    async function update(userId: string, data: object) {
      const { status } = await axios.put(`http://127.0.0.1:${port}/users/${userId}`, data, {
        headers: { Authorization: `Bearer ${token}` },
        proxy: false,
        validateStatus: () => true,
      });
      return status;
    }

    return { id, username: login.username, update };
  }

  async function expectUser(id: string, expected: object) {
    const select = { firstname: true, lastname: true, role: true };
    expect(await prisma.user.findUnique({ where: { id }, select })).to.deep.equal(expected);
  }

  it('lets admins save their own name and password with the role they already have', async () => {
    const admin = await addUser('admin');
    // The Users page always sends all of these
    const update = { ...NEW_NAME, role: 'admin', password: 'new password' };

    expect(await admin.update(admin.id, update)).to.equal(200);

    await expectUser(admin.id, { ...NEW_NAME, role: 'admin' });
    await userService.login(admin.username, 'new password');
  });

  it('lets users who are not admins save their own name and password', async () => {
    const user = await addUser('user');

    expect(await user.update(user.id, { ...NEW_NAME, password: 'new password' })).to.equal(200);

    await expectUser(user.id, { ...NEW_NAME, role: 'user' });
    await userService.login(user.username, 'new password');
  });

  it('lets admins change the name and role of others', async () => {
    const admin = await addUser('admin');
    const user = await addUser('user');

    expect(await admin.update(user.id, { ...NEW_NAME, role: 'admin' })).to.equal(200);

    await expectUser(user.id, { ...NEW_NAME, role: 'admin' });
  });

  for (const [role, newRole] of [
    ['admin', 'user'],
    ['admin', ''],
    ['user', 'admin'],
  ]) {
    it(`does not let users change their own role from "${role}" to "${newRole}"`, async () => {
      const user = await addUser(role);

      expect(await user.update(user.id, { ...NEW_NAME, role: newRole })).to.equal(403);

      await expectUser(user.id, { ...OLD_NAME, role });
    });
  }

  it('does not let users who are not admins update others', async () => {
    const user = await addUser('user');
    const other = await addUser('user');

    expect(await user.update(other.id, NEW_NAME)).to.equal(403);

    await expectUser(other.id, { ...OLD_NAME, role: 'user' });
  });

  it('does not bring back a role that another admin takes away at the same time', async () => {
    const admin = await addUser('admin');
    const updateUser = userService.updateUser.bind(userService);
    sandbox.stub(userService, 'updateUser').callsFake(async (id, data) => {
      await prisma.user.update({ where: { id }, data: { role: 'user' } });
      return updateUser(id, data);
    });

    expect(await admin.update(admin.id, { ...NEW_NAME, role: 'admin' })).to.equal(200);

    await expectUser(admin.id, { ...NEW_NAME, role: 'user' });
  });
});
