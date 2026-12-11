import test from 'node:test';
import assert from 'node:assert/strict';
import { isAdministrator, isExecutiveOrInventoryManager } from './roleChecks';

test('role checks recognize administrator variants', () => {
  assert.equal(isAdministrator({ roleId: 'role-admin', role: 'admin' } as any), true);
  assert.equal(isAdministrator({ roleId: 'role-operator', role: 'operator' } as any), false);
});

test('role checks recognize CEO and inventory manager variants', () => {
  assert.equal(isExecutiveOrInventoryManager({ roleId: 'role-ceo', role: 'ceo' } as any), true);
  assert.equal(isExecutiveOrInventoryManager({ roleId: 'role-inventory-manager', role: 'inventory-manager' } as any), true);
  assert.equal(isExecutiveOrInventoryManager({ roleId: 'role-operator', role: 'operator' } as any), false);
});
