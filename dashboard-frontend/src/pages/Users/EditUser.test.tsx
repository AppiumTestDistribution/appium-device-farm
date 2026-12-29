import { createRoot, Root } from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Header from '../../components/header/Header';
import { AuthProvider } from '../../contexts/AuthContext';
import UsersPage from './Users';

/** The form to edit a user must only offer changes that the server saves. */

const created = { createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
const ADMIN = { id: 'id-1', username: 'grace', firstname: 'Grace', lastname: 'Murray' };
const USER = { id: 'id-2', username: 'ada', firstname: 'Ada', lastname: 'Byron' };

/** The users in the database. The first one is logged in. */
let users: (typeof ADMIN & { role: string })[];
let container: HTMLElement;
let root: Root;

async function server(url: URL, init?: RequestInit) {
  if (init?.method === 'PUT') {
    const changes = JSON.parse(init.body as string);
    if (url.pathname.endsWith(ADMIN.id) && changes.role) {
      return new Response('{"message":"You do not have permission"}', { status: 401 });
    }
    users = users.map((user) => (url.pathname.endsWith(user.id) ? { ...user, ...changes } : user));
  }
  return new Response(JSON.stringify(url.pathname.endsWith('/auth/me') ? users[0] : users));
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

async function click(selector: string, text: string) {
  (await find(selector, text)).click();
}

async function type(name: string, value: string) {
  const input = await find(`input[name="${name}"]`);
  // React does not notice a plain assignment
  Reflect.set(HTMLInputElement.prototype, 'value', value, input);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

async function edit(user: typeof ADMIN) {
  const row = await find('.grid', user.username);
  row.querySelector<HTMLElement>('button[title="Actions"]')?.click();
  await click('button', 'Edit User');
}

/** The form closes when the server has saved the user */
async function save() {
  await type('password', 'any password');
  await click('button', 'Save Changes');
  await vi.waitFor(() => expect(container.querySelector('input')).toBeNull());
}

beforeEach(() => {
  users = [
    { ...ADMIN, ...created, role: 'admin' },
    { ...USER, ...created, role: 'user' },
  ];
  vi.stubGlobal('fetch', vi.fn(server));
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  root.render(
    <HashRouter>
      <AuthProvider>
        <Header />
        <UsersPage />
      </AuthProvider>
    </HashRouter>,
  );
});

afterEach(() => {
  root.unmount();
  container.remove();
  vi.unstubAllGlobals();
});

describe('the form to edit a user', () => {
  it('changes the role of another user', async () => {
    await edit(USER);
    await click('span', 'User');
    await click('div', 'Admin');
    await save();

    expect(users[1].role).toBe('admin');
  });

  it('does not offer admins to change their own role', async () => {
    await edit(ADMIN);
    await click('span', 'Admin');

    const options = [...container.querySelectorAll('div')].map(({ textContent }) => textContent);
    expect(options).not.toContain('User');
  });

  it('saves the name of the admin who is logged in', async () => {
    await edit(ADMIN);
    await type('lastname', 'Hopper');
    await save();

    expect(users[0]).toMatchObject({ lastname: 'Hopper', role: 'admin' });
  });

  it('shows the new name of the admin in the header', async () => {
    await find('nav', 'GM');
    await edit(ADMIN);
    await type('lastname', 'Hopper');
    await save();

    await find('nav', 'GH');
  });

  it('forgets its errors when it is closed', async () => {
    await edit(USER);
    await type('firstname', '');
    await click('button', 'Save Changes');
    await find('p', 'First name is required');

    await click('button', 'Cancel');
    await edit(USER);

    expect(container.textContent).not.toContain('First name is required');
  });

  it('shows the username, but does not offer to change it', async () => {
    await edit(USER);

    const username = await find('input[name="username"]');
    expect(username).toMatchObject({ value: 'ada', disabled: true });
  });
});
