import { request } from './client';

export const requestOtp = (phone) => request('/auth/request-otp', { method: 'POST', body: { phone }, auth: false });
export const register = (payload) => request('/auth/register', { method: 'POST', body: payload, auth: false });
export const login = (phone, password) => request('/auth/login', { method: 'POST', body: { phone, password }, auth: false });
export const logout = (refreshToken) => request('/auth/logout', { method: 'POST', body: { refreshToken }, auth: false });

export const lookupUser = (phone) => request(`/users/lookup?phone=${encodeURIComponent(phone)}`);
export const getUserById = (id) => request(`/users/${id}`);
export const updatePublicKey = (publicKey) => request('/me/key', { method: 'PUT', body: { publicKey } });
