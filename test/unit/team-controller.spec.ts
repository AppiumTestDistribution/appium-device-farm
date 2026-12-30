import { expect } from 'chai';
import sinon from 'sinon';
import { v4 as uuidv4 } from 'uuid';
import { teamController } from '../../src/auth/controllers/team.controller';
import { teamService } from '../../src/auth/services/team.service';
import { prisma } from '../../src/prisma';

type What = 'members' | 'devices';

describe('Changing the members or devices of a team', () => {
  const NODE = uuidv4();
  /** Each of them is the id of a user and of a device */
  const IDS = [uuidv4(), uuidv4(), uuidv4()];
  const [FIRST, SECOND, THIRD] = IDS;
  let teamId: string;
  let otherTeamId: string;

  before(async () => {
    const any = { name: 'any', host: 'any', version: 'any', platform: 'android' };
    const person = { firstname: 'any', lastname: 'any', password: 'any' };
    await prisma.node.create({
      data: { id: NODE, name: 'any', host: 'any', os: 'any', jwtSecretToken: 'any' },
    });
    for (const id of IDS) {
      await prisma.device.create({ data: { ...any, id, udid: id, nodeId: NODE } });
      await prisma.user.create({ data: { ...person, id, username: id, accessKey: id } });
    }
  });

  after(async () => {
    await prisma.node.delete({ where: { id: NODE } });
    await prisma.user.deleteMany({ where: { id: { in: IDS } } });
  });

  beforeEach(async () => {
    teamId = (await teamService.createTeam(uuidv4())).id;
    otherTeamId = (await teamService.createTeam(uuidv4())).id;
  });

  afterEach(async () => {
    await teamService.deleteTeam(teamId);
    await teamService.deleteTeam(otherTeamId);
  });

  async function change(what: What, add: string[], remove: string[], id = teamId) {
    const req = { params: { id }, body: { add, remove } } as any;
    const res = { status: sinon.stub().returnsThis(), json: sinon.stub() } as any;
    if (what === 'members') await teamController.addUserToTeam(req, res);
    else await teamController.addDeviceToTeam(req, res);
    return { status: res.status.firstCall.args[0], body: res.json.firstCall.args[0] };
  }

  async function idsInTeam(what: What, id = teamId) {
    const team = await teamService.getTeamById(id);
    return what === 'members'
      ? team.teamMembers.map(({ userId }) => userId)
      : team.teamDevices.map(({ deviceId }) => deviceId);
  }

  for (const what of ['members', 'devices'] as const) {
    it(`replaces ${what} of this team only`, async () => {
      await change(what, [FIRST, SECOND], []);
      await change(what, [FIRST], [], otherTeamId);

      const { status, body } = await change(what, [THIRD], [FIRST]);

      expect(status).to.equal(201);
      expect(body).to.have.lengthOf(1);
      expect(await idsInTeam(what)).to.have.members([SECOND, THIRD]);
      expect(await idsInTeam(what, otherTeamId)).to.have.members([FIRST]);
    });

    it(`accepts ${what} that are in both lists`, async () => {
      await change(what, [FIRST], []);

      const { status } = await change(what, [FIRST, SECOND], [FIRST]);

      expect(status).to.equal(201);
      expect(await idsInTeam(what)).to.have.members([FIRST, SECOND]);
    });

    it(`removes no ${what} if one of the new ones does not exist`, async () => {
      await change(what, [FIRST], []);

      const { status } = await change(what, [SECOND, 'an unknown id'], [FIRST]);

      expect(status).to.equal(400);
      expect(await idsInTeam(what)).to.have.members([FIRST]);
    });

    it(`removes no ${what} for a request that comes too late`, async () => {
      await change(what, [FIRST, SECOND], []);

      // Both add the same one, so only one of them can succeed
      const answers = await Promise.all([
        change(what, [THIRD], [FIRST]),
        change(what, [THIRD], [SECOND]),
      ]);

      expect(answers.map(({ status }) => status)).to.have.members([201, 400]);
      expect(await idsInTeam(what)).to.have.lengthOf(2);
    });
  }
});
