/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

#include <Security/Security.h>
#include <stdio.h>
#include <string.h>

// A temporary, explicitly named file keychain exercises the macOS code-signing ACL.
static int check(OSStatus status) {
	if (status != errSecSuccess) {
		fprintf(stderr, "Keychain OSStatus: %d\n", (int)status);
		return 1;
	}
	return 0;
}

int main(int argc, char **argv) {
	if (argc != 3 || check(SecKeychainSetUserInteractionAllowed(false))) {
		return 1;
	}
	SecKeychainRef keychain = NULL;
	if (check(SecKeychainOpen(argv[1], &keychain)) || !keychain) {
		return 1;
	}

	const char service[] = "VSKode temporary signing test";
	const char account[] = "fixture";
	const char sample[] = "not-a-secret";
	printf("Test build %d: %s\n", BUILD_NUMBER, argv[2]);
	if (strcmp(argv[2], "create") == 0) {
		return check(SecKeychainAddGenericPassword(keychain, sizeof(service)-1, service,
			sizeof(account)-1, account, sizeof(sample)-1, sample, NULL));
	}

	UInt32 length = 0;
	void *data = NULL;
	OSStatus status = SecKeychainFindGenericPassword(keychain, sizeof(service)-1, service,
		sizeof(account)-1, account, &length, &data, NULL);
	if (strcmp(argv[2], "deny") == 0) {
		return status == errSecInteractionNotAllowed || status == errSecAuthFailed ? 0 : 1;
	}
	if (check(status)) {
		return 1;
	}
	int result = length != sizeof(sample)-1 || memcmp(data, sample, length) != 0;
	SecKeychainItemFreeContent(NULL, data);
	return result;
}
