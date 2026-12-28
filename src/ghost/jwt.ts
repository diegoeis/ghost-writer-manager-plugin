/**
 * Ghost Admin API token (JWT, HS256) built only with web APIs
 * (TextEncoder, Web Crypto) and Obsidian's arrayBufferToBase64, so it runs
 * on desktop and on mobile, where Node's Buffer does not exist.
 */
import { arrayBufferToBase64 } from 'obsidian';

const encoder = new TextEncoder();

/** Base64url without padding, from raw bytes. */
export function bytesToBase64Url(bytes: Uint8Array): string {
	const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
	return arrayBufferToBase64(buffer)
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=/g, '');
}

/** Base64url without padding, from a string encoded as UTF-8. */
export function base64UrlEncode(str: string): string {
	return bytesToBase64Url(encoder.encode(str));
}

/** Hex string to bytes (the Admin API secret is hex). */
export function hexToBytes(hex: string): Uint8Array {
	const bytes = new Uint8Array(hex.length / 2);
	for (let i = 0; i < hex.length; i += 2) {
		bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
	}
	return bytes;
}

/**
 * Admin API token for an `id:secret` key. `iat` is in seconds; the token
 * expires 5 minutes later.
 */
export async function createGhostAdminToken(apiKey: string, iat: number = Math.floor(Date.now() / 1000)): Promise<string> {
	const [id, secret] = apiKey.split(':');
	if (!id || !secret) {
		throw new Error('Invalid Admin API key format. Expected format: id:secret');
	}

	const header = { alg: 'HS256', kid: id, typ: 'JWT' };
	const payload = { iat, exp: iat + 5 * 60, aud: '/admin/' };
	const unsignedToken = `${base64UrlEncode(JSON.stringify(header))}.${base64UrlEncode(JSON.stringify(payload))}`;

	const keyData = hexToBytes(secret);
	const key = await crypto.subtle.importKey(
		'raw',
		keyData.buffer as ArrayBuffer,
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(unsignedToken));

	return `${unsignedToken}.${bytesToBase64Url(new Uint8Array(signature))}`;
}
