import { createRoot, Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ApiTokens from './ApiToken';

/** The server can refuse a new token. The form must say so and not show it as created. */

/** The tokens in the database */
let tokens: { id: string; name: string; token: string }[];
let container: HTMLElement;
let root: Root;

async function server(url: URL, init?: RequestInit) {
  if (init?.method === 'DELETE') {
    tokens = tokens.filter(({ id }) => !url.pathname.endsWith(`/${id}`));
    return new Response(null, { status: 204 });
  }
  if (init?.method === 'POST') {
    const { name } = JSON.parse(init.body as string);
    if (tokens.some((token) => token.name === name)) {
      return new Response('{"error":"Token with this name already exists"}', { status: 400 });
    }
    const token = { id: `id-of-${name}`, name, token: `secret-of-${name}` };
    tokens.push(token);
    return new Response(JSON.stringify(token), { status: 201 });
  }
  return new Response(JSON.stringify(tokens));
}

function shows(text: string) {
  return vi.waitFor(() => expect(container.textContent).toContain(text));
}

/** Clicks the last button with the text, because an open form comes after the page */
function click(text: string) {
  return vi.waitFor(() => {
    const buttons = [...container.querySelectorAll('button')].filter(
      (button) => !button.disabled && (button.title || button.textContent) === text,
    );
    expect(buttons).not.toEqual([]);
    buttons.at(-1)?.click();
  });
}

function nameField() {
  return container.querySelector<HTMLInputElement>('input[placeholder^="e.g."]');
}

function typeName(name: string) {
  return vi.waitFor(() => {
    // React does not notice a plain assignment
    Reflect.set(HTMLInputElement.prototype, 'value', name, nameField());
    nameField()?.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function createToken(name: string) {
  await click('Generate New Token');
  await typeName(name);
  await click('Create');
}

beforeEach(async () => {
  tokens = [{ id: 'id-of-ci', name: 'ci', token: 'secret-of-ci' }];
  vi.stubGlobal('fetch', vi.fn(server));
  vi.stubGlobal('confirm', () => true);
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  root.render(<ApiTokens />);
  await vi.waitFor(() => expect(container.querySelector('td')?.textContent).toBe('ci'));
});

afterEach(() => {
  root.unmount();
  container.remove();
  vi.unstubAllGlobals();
});

describe('the form to create an API token', () => {
  it('shows the new token', async () => {
    await createToken('mac');

    await shows('Token created!Token:secret-of-mac');
    expect(nameField()).toBeNull();
  });

  it('says why the server refuses a token and keeps what was typed', async () => {
    await createToken('mac');
    await shows('Token created!');
    await createToken('mac');

    await shows('Failed to create token: Token with this name already exists');
    expect(nameField()?.value).toBe('mac');
    expect(container.textContent).not.toContain('Token created!');
  });

  it('can be sent again after a refusal', async () => {
    await createToken('ci');
    await shows('already exists');

    await typeName('mac');
    await click('Create');

    await shows('Token created!Token:secret-of-mac');
    expect(container.textContent).not.toContain('already exists');
  });

  it('says so if the login has expired', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response('{"message":"Invalid or expired token"}', { status: 401 }),
    );
    await createToken('mac');

    await shows('Failed to create token: Invalid or expired token');
  });

  it('says so if the server gives no reason', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('Bad Gateway', { status: 502 }));
    await createToken('mac');

    await shows('Failed to create token: HTTP 502');
  });

  it('says so if the server cannot be reached', async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await createToken('mac');

    await shows('Failed to create token: Failed to fetch');
  });

  it('opens without an error after the only token was deleted', async () => {
    await click('Delete');
    await vi.waitFor(() => expect(tokens).toEqual([]));
    // The page has to handle the answer first
    await new Promise((resolve) => setTimeout(resolve));

    await click('Generate your first Identity Token');

    await shows('Generate Identity Token');
    expect(container.textContent).not.toContain('Failed to delete token');
  });
});
