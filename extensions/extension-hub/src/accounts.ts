/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { githubApi, secureUrl, sha256, type GitSource } from './model';

export class Accounts {
	constructor(private readonly secrets: vscode.SecretStorage) { }

	private key(api: string): string {
		return `extensionHub.token.${sha256(api)}`;
	}

	async credential(source: GitSource): Promise<string | undefined> {
		if (source.auth === 'token') {
			return this.secrets.get(this.key(source.api));
		}
		if (source.auth === 'session' && source.api === githubApi) {
			const account = (await vscode.authentication.getAccounts('github')).find(a => a.id === source.account);
			if (!account) {
				return undefined;
			}
			const session = await vscode.authentication.getSession('github', ['repo'], { account, silent: true });
			if (session?.account.id === account.id) {
				return session.accessToken;
			}
		}
		return undefined;
	}

	async choose(api = githubApi, manage = false): Promise<Pick<GitSource, 'auth' | 'account'> | undefined> {
		const hasToken = !!(await this.secrets.get(this.key(api)));
		const options = [];
		if (!manage) {
			options.push({ label: '$(globe) Public Repository', description: 'No credentials', value: 'public' });
		}
		if (api === githubApi) {
			options.push({ label: '$(github) Sign in with GitHub', description: 'Use a GitHub account', value: 'session' });
		}
		if (hasToken && !manage) {
			options.push({ label: '$(key) Use Saved Token', value: 'saved' });
		}
		options.push({ label: hasToken ? '$(key) Replace Access Token' : '$(key) Add Access Token', description: 'Stored in Secret Storage', value: 'token' });
		if (hasToken) {
			options.push({ label: '$(trash) Forget Access Token', value: 'delete' });
		}
		const host = secureUrl(api).host;
		const choice = await vscode.window.showQuickPick(options, { title: `Extension Hub · ${host}`, ignoreFocusOut: true });
		switch (choice?.value) {
			case 'public': return { auth: 'public' };
			case 'session': {
				const accounts = await vscode.authentication.getAccounts('github');
				const account = accounts.length > 1
					? await vscode.window.showQuickPick(accounts.map(a => ({ label: a.label, account: a })), { title: 'Choose GitHub Account' })
					: undefined;
				if (accounts.length > 1 && !account) {
					return undefined;
				}
				const session = await vscode.authentication.getSession('github', ['repo'], { createIfNone: true, account: account?.account });
				return { auth: 'session', account: session.account.id };
			}
			case 'delete':
				if (await vscode.window.showWarningMessage(`Remove the saved token for ${host}?`, { modal: true }, 'Remove')) {
					await this.secrets.delete(this.key(api));
				}
				return undefined;
			case 'token': {
				const value = await vscode.window.showInputBox({
					title: `Access Token for ${host}`, password: true, ignoreFocusOut: true,
					prompt: `Used for registered repositories at ${api}. Grant read-only access to repository contents.`,
					validateInput: text => /^\S+$/.test(text) ? undefined : 'Enter a valid token.'
				});
				if (!value) {
					return undefined;
				}
				await this.secrets.store(this.key(api), value);
				return { auth: 'token' };
			}
			case 'saved': return { auth: 'token' };
			default: return undefined;
		}
	}
}
