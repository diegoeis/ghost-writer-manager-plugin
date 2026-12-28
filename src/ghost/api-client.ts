import { App, requestUrl, RequestUrlResponse } from 'obsidian';
import { GhostPost, PostEmailOptions } from '../types';

/**
 * Ghost Admin API Client
 * Uses Obsidian's requestUrl instead of fetch to bypass CORS
 */
export class GhostAPIClient {
	private apiUrl: string;
	private apiKey: string;
	private app: App;

	constructor(ghostUrl: string, apiKey: string, app: App) {
		this.apiUrl = ghostUrl;
		this.apiKey = apiKey;
		this.app = app;
	}

	/**
	 * Update credentials
	 */
	updateCredentials(ghostUrl: string, apiKey: string): void {
		this.apiUrl = ghostUrl;
		this.apiKey = apiKey;
		this.newsletterSlug = null;
	}

	/**
	 * Generate JWT token for Ghost Admin API
	 * Format: {id}:{secret}
	 */
	private async generateToken(): Promise<string> {
		if (!this.apiKey) {
			throw new Error('Admin API key not configured');
		}

		const [id, secret] = this.apiKey.split(':');

		if (!id || !secret) {
			throw new Error('Invalid Admin API key format. Expected format: id:secret');
		}

		console.debug('[Ghost JWT] Generating token...');
		console.debug('[Ghost JWT] ID length:', id.length);
		console.debug('[Ghost JWT] Secret length:', secret.length);
		console.debug('[Ghost JWT] Secret is hex?', /^[0-9a-f]+$/i.test(secret));

		// Generate JWT token
		// Header (order matters for some JWT implementations)
		const header = {
			alg: 'HS256',
			kid: id,
			typ: 'JWT'
		};

		// Payload
		const payload = {
			iat: Math.floor(Date.now() / 1000),
			exp: Math.floor(Date.now() / 1000) + (5 * 60), // 5 minutes
			aud: '/admin/'
		};

		console.debug('[Ghost JWT] Payload:', payload);

		// Encode header and payload
		const encodedHeader = this.base64UrlEncode(JSON.stringify(header));
		const encodedPayload = this.base64UrlEncode(JSON.stringify(payload));

		console.debug('[Ghost JWT] Encoded header:', encodedHeader);
		console.debug('[Ghost JWT] Encoded payload:', encodedPayload);

		// Create signature
		const unsignedToken = `${encodedHeader}.${encodedPayload}`;
		const signature = await this.createSignature(unsignedToken, secret);

		console.debug('[Ghost JWT] Signature:', signature);

		const token = `${unsignedToken}.${signature}`;
		console.debug('[Ghost JWT] Final token length:', token.length);

		return token;
	}

	/**
	 * Base64 URL encode
	 */
	private base64UrlEncode(str: string): string {
		const base64 = Buffer.from(str, 'utf8').toString('base64');
		return base64
			.replace(/\+/g, '-')
			.replace(/\//g, '_')
			.replace(/=/g, '');
	}

	/**
	 * Convert hex string to buffer
	 */
	private hexToBuffer(hex: string): Uint8Array {
		const bytes = new Uint8Array(hex.length / 2);
		for (let i = 0; i < hex.length; i += 2) {
			bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
		}
		return bytes;
	}

	/**
	 * Create HMAC SHA256 signature
	 */
	private async createSignature(data: string, secret: string): Promise<string> {
		const encoder = new TextEncoder();

		// Ghost Admin API secret is in hex format, need to convert to buffer
		const keyData = this.hexToBuffer(secret);
		const messageData = encoder.encode(data);

		// Import key - buffer coercion needed for TypeScript compatibility
		const key = await crypto.subtle.importKey(
			'raw',
			keyData.buffer as ArrayBuffer,
			{ name: 'HMAC', hash: 'SHA-256' },
			false,
			['sign']
		);

		// Sign
		const signature = await crypto.subtle.sign('HMAC', key, messageData);

		// Convert to base64url
		const base64 = Buffer.from(signature).toString('base64');
		return base64
			.replace(/\+/g, '-')
			.replace(/\//g, '_')
			.replace(/=/g, '');
	}

	/**
	 * Make authenticated request to Ghost Admin API
	 */
	private async makeRequest(
		endpoint: string,
		method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET',
		body?: unknown
	): Promise<RequestUrlResponse> {
		const token = await this.generateToken();
		const url = `${this.apiUrl}/ghost/api/admin${endpoint}`;

		const headers: Record<string, string> = {
			'Authorization': `Ghost ${token}`,
			'Content-Type': 'application/json',
			'Accept-Version': 'v5.0'
		};

		const options: Parameters<typeof requestUrl>[0] = {
			url,
			method,
			headers,
			throw: false // Don't throw on HTTP errors, we'll handle them
		};

		if (body) {
			options.body = JSON.stringify(body);
		}

		return await requestUrl(options);
	}

	/**
	 * Test connection to Ghost Admin API
	 */
	async testConnection(): Promise<boolean> {
		try {
			const response = await this.makeRequest('/site/');

			if (response.status === 200) {
				return true;
			}

			console.error('Ghost connection test failed:', response.status, response.text);
			return false;
		} catch (error) {
			console.error('Ghost connection test error:', error);
			return false;
		}
	}

	/**
	 * Get all posts
	 */
	async getPosts(filter?: string, limit: number | 'all' = 15, order?: string): Promise<GhostPost[]> {
		try {
			let endpoint = `/posts/?formats=html,lexical&include=tags&limit=${limit}`;
			if (filter) {
				endpoint += `&filter=${encodeURIComponent(filter)}`;
			}
			if (order) {
				endpoint += `&order=${encodeURIComponent(order)}`;
			}

			const response = await this.makeRequest(endpoint);

			if (response.status !== 200) {
				throw new Error(`Failed to fetch posts: ${response.status} ${response.text}`);
			}

			const data = response.json as { posts: GhostPost[] };
			return data.posts || [];
		} catch (error) {
			console.error('Error fetching posts:', error);
			throw error;
		}
	}

	/**
	 * Get a single post by ID
	 */
	async getPost(postId: string): Promise<GhostPost> {
		try {
			const endpoint = `/posts/${postId}/?formats=html,lexical&include=tags`;
			const response = await this.makeRequest(endpoint);

			if (response.status !== 200) {
				throw new Error(`Failed to fetch post: ${response.status} ${response.text}`);
			}

			const data = response.json as { posts: GhostPost[] };
			return data.posts[0];
		} catch (error) {
			console.error('Error fetching post:', error);
			throw error;
		}
	}

	/**
	 * Slug of the site's first active newsletter (lowest sort_order), cached per client.
	 */
	private newsletterSlug: string | null = null;

	async getDefaultNewsletterSlug(): Promise<string> {
		if (this.newsletterSlug) return this.newsletterSlug;
		const response = await this.makeRequest('/newsletters/?filter=status:active&limit=all');
		if (response.status !== 200) {
			throw new Error(`Failed to fetch newsletters: ${response.status} ${response.text}`);
		}
		const list = (response.json as { newsletters: Array<{ slug: string; sort_order: number }> }).newsletters;
		if (!list.length) throw new Error('No active newsletter on this Ghost site');
		list.sort((a, b) => a.sort_order - b.sort_order);
		this.newsletterSlug = list[0].slug;
		return this.newsletterSlug;
	}

	/**
	 * Query string that makes Ghost email the post when it goes scheduled/published.
	 * Sent on every save until the post is published, so a post the plugin schedules
	 * always keeps site + email (Ghost sends the email only once).
	 */
	private emailQuery(email?: PostEmailOptions): string {
		if (!email) return '';
		return `?newsletter=${encodeURIComponent(email.newsletter)}&email_segment=${encodeURIComponent(email.segment)}`;
	}

	/**
	 * Create a new post
	 */
	async createPost(post: Partial<GhostPost>, email?: PostEmailOptions): Promise<GhostPost> {
		try {
			const sendsEmail = post.status === 'scheduled' || post.status === 'published';
			const response = await this.makeRequest(`/posts/${sendsEmail ? this.emailQuery(email) : ''}`, 'POST', { posts: [post] });

			if (response.status !== 201) {
				throw new Error(`Failed to create post: ${response.status} ${response.text}`);
			}

			const data = response.json as { posts: GhostPost[] };
			return data.posts[0];
		} catch (error) {
			console.error('Error creating post:', error);
			throw error;
		}
	}

	/**
	 * Update an existing post.
	 * Pass `current` when the caller already fetched the post, to skip a second request.
	 */
	async updatePost(postId: string, post: Partial<GhostPost>, email?: PostEmailOptions, current?: GhostPost): Promise<GhostPost> {
		try {
			// First, get the current post to retrieve updated_at
			let currentPost = current ?? await this.getPost(postId);
			// A published post has had its one email chance already; never re-send.
			const sendsEmail = currentPost.status !== 'published'
				&& (post.status === 'scheduled' || post.status === 'published');

			// Ghost rejects a direct published → scheduled transition with
			// 422 "Your post is already published, please reload your page."
			// Its own editor requires unpublishing first, so revert the post to
			// draft before applying the schedule.
			if (currentPost.status === 'published' && post.status === 'scheduled') {
				console.debug('[Ghost API] Post is published; reverting to draft before rescheduling');
				const revertResponse = await this.makeRequest(`/posts/${postId}/`, 'PUT', {
					posts: [{ status: 'draft', updated_at: currentPost.updated_at }]
				});
				if (revertResponse.status !== 200) {
					throw new Error(`Failed to unpublish post before rescheduling: ${revertResponse.status} ${revertResponse.text}`);
				}
				currentPost = (revertResponse.json as { posts: GhostPost[] }).posts[0];
			}

			// Include updated_at from current post for version control
			const postWithVersion = {
				...post,
				updated_at: currentPost.updated_at
			};

			console.debug('[Ghost API] Sending update with fields:', Object.keys(postWithVersion));
			console.debug('[Ghost API] Custom excerpt value:', postWithVersion.custom_excerpt);
			console.debug('[Ghost API] Full post data:', JSON.stringify(postWithVersion, null, 2).substring(0, 500));

			const query = sendsEmail ? this.emailQuery(email) : '';
			const response = await this.makeRequest(`/posts/${postId}/${query}`, 'PUT', { posts: [postWithVersion] });

			if (response.status !== 200) {
				throw new Error(`Failed to update post: ${response.status} ${response.text}`);
			}

			const data = response.json as { posts: GhostPost[] };
			return data.posts[0];
		} catch (error) {
			console.error('Error updating post:', error);
			throw error;
		}
	}

	/**
	 * Delete a post
	 */
	async deletePost(postId: string): Promise<void> {
		try {
			const response = await this.makeRequest(`/posts/${postId}/`, 'DELETE');

			if (response.status !== 204) {
				throw new Error(`Failed to delete post: ${response.status} ${response.text}`);
			}
		} catch (error) {
			console.error('Error deleting post:', error);
			throw error;
		}
	}
}
