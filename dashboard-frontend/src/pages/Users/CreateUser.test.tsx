import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import UsersPage from './Users';

/** The server can refuse a new user. The form must say so and keep what was typed. */

const USER = { id: 'id-1', username: 'ada', firstname: 'Ada', lastname: 'Byron', role: 'user' };

/** The users in the database */
let users: (typeof USER)[];
let container: HTMLElement;
let root: Root;

async function server(_url: URL, init?: RequestInit) {
  if (init?.method === 'POST') {
    const user = JSON.parse(init.body as string);
    if (users.some(({ username }) => username === user.username)) {
      return new Response('{"message":"User already exists"}', { status: 400 });
    }
    users.push({ ...user, id: 'id-2' });
  }
  return new Response(JSON.stringify(users));
}

/** Waits for the element. The last one counts, because an open form comes after the page. */
function find(selector: string, text = '') {
  return vi.waitFor(() => {
    const element = [...container.querySelectorAll<HTMLElement>(selector)]
      .filter(({ textContent }) => textContent?.includes(text))
      .at(-1);
    if (!element) throw new Error(`The page does not show ${selector} "${text}"`);
    return element;
  });
}

async function click(button: string) {
  (await find('button', button)).click();
}

async function type(name: string, value: string) {
  const input = await find(`input[name="${name}"]`);
  // React does not notice a plain assignment
  Reflect.set(HTMLInputElement.prototype, 'value', value, input);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function createUser(username: string) {
  await click('Create User');
  await type('firstname', 'Grace');
  await type('lastname', 'Hopper');
  await type('username', username);
  await type('password', 'any password');
  await click('Create User');
}

function formCloses() {
  return vi.waitFor(() => expect(container.querySelector('input')).toBeNull());
}

beforeEach(async () => {
  users = [USER];
  vi.stubGlobal('fetch', vi.fn(server));
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  root.render(<UsersPage />);
  await find('.grid', 'ada');
});

afterEach(() => {
  root.unmount();
  container.remove();
  vi.unstubAllGlobals();
});

describe('the form to create a user', () => {
  it('closes when the user is created', async () => {
    await createUser('grace');

    await formCloses();
    await find('.grid', 'grace');
    expect(users[1]).toMatchObject({ firstname: 'Grace', lastname: 'Hopper', role: 'user' });
  });

  it('says why the server refuses a user and keeps what was typed', async () => {
    await createUser('ada');

    await find('p', 'Failed to create user: User already exists');
    const values = [...container.querySelectorAll('input')].map(({ value }) => value);
    expect(values).toEqual(['Grace', 'Hopper', 'ada', 'any password']);
  });

  it('can be sent again after a refusal', async () => {
    await createUser('ada');
    await find('p', 'User already exists');

    await type('username', 'grace');
    await click('Create User');

    await formCloses();
    expect(users.map(({ username }) => username)).toEqual(['ada', 'grace']);
  });

  it('says so if the server gives no reason', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('Bad Gateway', { status: 502 }));
    await createUser('grace');

    await find('p', 'Failed to create user: HTTP 502');
  });

  it('says so if the server cannot be reached', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await createUser('grace');

    await find('p', 'Failed to create user: Failed to fetch');
  });

  it('forgets its errors when it is opened again', async () => {
    await createUser('ada');
    await find('p', 'User already exists');

    await click('Cancel');
    await click('Create User');
    await find('input');

    expect(container.textContent).not.toContain('User already exists');
  });

  it('does not report a user that was created as failed', async () => {
    vi.mocked(fetch)
      .mockImplementationOnce(server as typeof fetch)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await createUser('grace');

    await find('div', 'Failed to fetch users');
    expect(container.textContent).not.toContain('Failed to create user');
  });
});
