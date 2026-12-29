import chai, { expect } from 'chai';
import chaiAsPromised from 'chai-as-promised';
import { v4 as uuidv4 } from 'uuid';
import { teamService } from '../../src/auth/services/team.service';
import { prisma } from '../../src/prisma';

chai.use(chaiAsPromised);

/** The panel shows the reasons of the server, so they must be sentences that people understand */
describe('Teams', () => {
  let team: { id: string; name: string };
  let other: { id: string; name: string };

  beforeEach(async () => {
    team = await teamService.createTeam(uuidv4(), 'old description');
    other = await teamService.createTeam(uuidv4());
  });

  afterEach(async () => {
    await prisma.team.deleteMany({ where: { id: { in: [team.id, other.id] } } });
  });

  it('cannot get the name of another team', async () => {
    const update = teamService.updateTeam(team.id, other.name);

    await expect(update).to.be.rejectedWith(/^Team already exists$/);
  });

  it('can get a new description and keep their name', async () => {
    const update = await teamService.updateTeam(team.id, team.name, 'new description');

    expect(update).to.include({ name: team.name, description: 'new description' });
  });

  it('can get a new description without a name', async () => {
    const update = await teamService.updateTeam(team.id, undefined, 'new description');

    expect(update).to.include({ name: team.name, description: 'new description' });
  });

  it('can be deleted once', async () => {
    await teamService.deleteTeam(team.id);

    await expect(teamService.deleteTeam(team.id)).to.be.rejectedWith(/^Team not found$/);
    expect(await prisma.team.count({ where: { id: { in: [team.id, other.id] } } })).to.equal(1);
  });
});
