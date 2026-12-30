import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuthContext from '../contexts/AuthContext';
import Teams from './Teams';

/** The server can refuse a change of a team. The page must say so and keep what was entered. */

const USER = { id: 'ada', username: 'ada', firstname: 'Ada', lastname: 'Byron', role: 'user' };
const DEVICE = { id: 'pixel', udid: 'pixel', name: 'Pixel', platform: 'android', version: '16' };

/** The teams in the database */
let teams: { id: string; name: string; description: string }[];
let container: HTMLElement;
let root: Root;

function refusal(message: string, status = 400) {
  return new Response(JSON.stringify({ message }), { status });
}

async function server({ pathname }: URL, init?: RequestInit) {
  const id = pathname.split('/').at(-1);
  if (init?.method === 'DELETE') {
    teams = teams.filter((team) => team.id !== id);
  } else if (init?.method) {
    const { name, description } = JSON.parse(init.body as string);
    if (teams.some((team) => team.name === name && team.id !== id)) {
      return refusal('Team already exists');
    }
    teams = [...teams.filter((team) => team.id !== id), { id: name, name, description }];
  }
  if (id === 'users') return new Response(JSON.stringify([USER]));
  return new Response(JSON.stringify(id === 'all' ? [DEVICE] : teams));
}

function shows(text: string) {
  return vi.waitFor(() => expect(container.textContent).toContain(text));
}

/** Clicks the last button with the text, because an open form comes after the page */
function click(text: string, times = 1) {
  return vi.waitFor(() => {
    const buttons = [...container.querySelectorAll('button')].filter(
      (button) => (button.title || button.textContent?.trim()) === text,
    );
    expect(buttons).not.toEqual([]);
    for (let i = 0; i < times; i++) buttons.at(-1)?.click();
  });
}

/** What the fields of the open form contain */
function values() {
  return [...container.querySelectorAll<HTMLInputElement>('input, textarea')].map((field) =>
    field.type === 'checkbox' ? field.checked : field.value,
  );
}

function type(name: 'name' | 'description', value: string) {
  return vi.waitFor(() => {
    const field = container.querySelector(`[name="${name}"]`);
    const { prototype } = name === 'name' ? HTMLInputElement : HTMLTextAreaElement;
    // React does not notice a plain assignment
    Reflect.set(prototype, 'value', value, field);
    field?.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** All forms but the one for a new team are in the menu of a team. This uses the last team. */
async function open(form: string) {
  if (form !== 'Add Team') await click('Actions');
  await click(form);
  await vi.waitFor(() => expect(values()).not.toEqual([]));
}

async function createTeam(name: string) {
  await open('Add Team');
  await type('name', name);
  await type('description', 'any description');
  await click('Create Team');
}

beforeEach(async () => {
  teams = [
    { id: 'web', name: 'web', description: 'Tests the site' },
    { id: 'mobile', name: 'mobile', description: 'Tests the app' },
  ];
  vi.stubGlobal('fetch', vi.fn(server));
  vi.stubGlobal('confirm', () => true);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  root.render(
    <AuthContext.Provider value={{ user: { role: 'admin' } } as never}>
      <Teams />
    </AuthContext.Provider>,
  );
  await shows('Tests the app');
});

afterEach(() => {
  root.unmount();
  container.remove();
  vi.unstubAllGlobals();
});

describe('the forms of the Teams page', () => {
  it('close when the server accepts the change', async () => {
    await createTeam('backend');

    await shows('backend');
    expect(values()).toEqual([]);
  });

  it('say why the server refuses a new team and keep what was typed', async () => {
    await createTeam('web');

    await shows('Failed to save team: Team already exists');
    expect(values()).toEqual(['web', 'any description']);
  });

  it('say why the server refuses a new name and keep what was typed', async () => {
    await open('Edit Team');
    await type('name', 'web');
    await click('Save Changes');

    await shows('Failed to save team: Team already exists');
    expect(values()).toEqual(['web', 'Tests the app']);
  });

  it.each([
    ['Manage Users', 'Save Members', 'Failed to save team members: '],
    ['Manage Devices', 'Save Devices', 'Failed to save team devices: '],
  ])('say why the server refuses "%s" and keep the selection', async (form, save, message) => {
    await open(form);
    container.querySelector<HTMLElement>('[type="checkbox"]')?.click();
    await shows('1 ');
    vi.mocked(fetch).mockResolvedValueOnce(refusal('One or more of them not found'));
    await click(save);

    await shows(`${message}One or more of them not found`);
    expect(values()).toEqual(['', true]);
  });

  it('can be sent again after a refusal', async () => {
    await createTeam('web');
    await shows('already exists');

    await type('name', 'backend');
    await click('Create Team');

    await vi.waitFor(() => expect(values()).toEqual([]));
    expect(teams.map(({ name }) => name)).toEqual(['web', 'mobile', 'backend']);
  });

  it('say so if the server gives no reason', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('Bad Gateway', { status: 502 }));
    await createTeam('backend');

    await shows('Failed to save team: HTTP 502');
  });

  it('say so if the server cannot be reached', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await createTeam('backend');

    await shows('Failed to save team: Failed to fetch');
  });

  it.each(['Add Team', 'Edit Team', 'Manage Users', 'Manage Devices'])(
    'have no old errors when they are opened with "%s"',
    async (form) => {
      await createTeam('web');
      await shows('already exists');
      await click('Cancel');

      await open(form);

      expect(container.textContent).not.toContain('already exists');
    },
  );

  it('have no error of a second click when they are opened again', async () => {
    await open('Add Team');
    await type('name', 'backend');
    await click('Create Team', 2);
    await vi.waitFor(() => expect(values()).toEqual([]));
    // The page has to handle both answers first
    await new Promise((resolve) => setTimeout(resolve));

    await open('Add Team');

    expect(container.textContent).not.toContain('already exists');
    expect(teams.map(({ name }) => name)).toEqual(['web', 'mobile', 'backend']);
  });

  it('refresh the list after a refusal, because it can be out of date', async () => {
    await open('Edit Team');
    teams = teams.filter(({ id }) => id !== 'mobile');
    vi.mocked(fetch).mockResolvedValueOnce(refusal('Team not found'));
    await click('Save Changes');

    await shows('Failed to save team: Team not found');
    await vi.waitFor(() => expect(container.querySelectorAll('[title="Actions"]').length).toBe(1));
  });

  it('keep the list if the login has expired', async () => {
    vi.mocked(fetch).mockImplementation(async () => refusal('Invalid or expired token', 401));
    await createTeam('backend');

    await shows('Failed to save team: Invalid or expired token');
    // The page has to handle the second answer, too
    await new Promise((resolve) => setTimeout(resolve));
    expect(container.textContent).toContain('Tests the app');
  });

  it('do not report a saved team as failed if the list cannot be loaded', async () => {
    vi.mocked(fetch)
      .mockImplementationOnce(server as typeof fetch)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await createTeam('backend');

    await shows('Failed to fetch teams');
    expect(container.textContent).not.toContain('Failed to save');
  });
});

describe('deleting a team', () => {
  it('removes the team from the list', async () => {
    await click('Actions');
    await click('Delete Team');

    await vi.waitFor(() => expect(container.textContent).not.toContain('Tests the app'));
    expect(teams.map(({ name }) => name)).toEqual(['web']);
  });

  it('says why the server refuses it', async () => {
    await click('Actions');
    vi.mocked(fetch).mockResolvedValueOnce(refusal('Insufficient permissions', 403));
    await click('Delete Team');

    await shows('Failed to delete team: Insufficient permissions');
  });
});
