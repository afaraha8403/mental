import { browserSupportsWebAuthn, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { api } from './api';

/** True when this browser can run WebAuthn ceremonies. The passkey controls are hidden otherwise. */
export function passkeysAvailable(): boolean {
  try {
    return browserSupportsWebAuthn();
  } catch {
    return false;
  }
}

/** True when the person closed or declined the browser's passkey prompt (not a server or device fault). */
export function ceremonyCancelled(e: unknown): boolean {
  const name = (e as { name?: unknown } | null)?.name;
  return name === 'NotAllowedError' || name === 'AbortError';
}

/** Runs the browser prompt and registers the new passkey under `name`. Throws what the browser or server throws. */
export async function addPasskey(name: string): Promise<void> {
  const options = (await api.passkeyRegisterOptions()) as PublicKeyCredentialCreationOptionsJSON;
  const response = await startRegistration({ optionsJSON: options });
  await api.passkeyRegisterVerify(name, response);
}

/** Runs the usernameless browser prompt and signs in with the chosen passkey. Throws what the browser or server throws. */
export async function signInWithPasskey(): Promise<void> {
  const { challengeId, options } = await api.passkeySignInOptions();
  const response = await startAuthentication({ optionsJSON: options as PublicKeyCredentialRequestOptionsJSON });
  await api.passkeySignInVerify(challengeId, response);
}
