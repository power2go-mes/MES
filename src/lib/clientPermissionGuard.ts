import type { User } from '../types';

let activeUser: User | null = null;

export const setClientPermissionUser = (user: User | null) => {
  activeUser = user;
};

export const requireClientPermission = (permission: string) => {
  if (!activeUser) throw new Error('Permission denied: no authenticated user.');
  if (activeUser.role === 'admin' || activeUser.roleId === 'role-admin') return;
  if (activeUser.permissions?.includes('ALL') || activeUser.permissions?.includes(permission)) return;
  throw new Error(`Permission denied: ${permission}`);
};
