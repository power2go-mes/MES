import type { User } from '../types';

export const isAdministrator = (user: User | null | undefined) =>
  user?.roleId === 'role-admin' || user?.role === 'admin';

export const isExecutiveOrInventoryManager = (user: User | null | undefined) =>
  user?.roleId === 'role-ceo' || user?.role === 'ceo'
  || user?.roleId === 'role-inventory-manager' || user?.role === 'inventory-manager';
