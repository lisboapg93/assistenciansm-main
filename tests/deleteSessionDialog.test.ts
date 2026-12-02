import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ReactElement, ReactNode } from 'react';
import { DeleteSessionDialog } from '../src/components/session/DeleteSessionDialog';
import { AlertDialog, AlertDialogAction, AlertDialogCancel } from '../src/components/ui/alert-dialog';
import type { Session } from '../src/types/database';

type AnyProps = Record<string, unknown> & { children?: ReactNode };

function findElement(node: ReactNode, type: unknown): ReactElement<AnyProps> | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, type);
      if (found) return found;
    }
    return null;
  }
  const element = node as ReactElement<AnyProps>;
  if (element.type === type) return element;
  return findElement(element.props?.children, type);
}

const session = { id: 's1', date: '2025-01-15T00:00:00+00:00', type: 'Extra' } as Session;

function render(isDeleting: boolean) {
  const calls = { confirm: 0, cancel: 0 };
  const tree = DeleteSessionDialog({
    session,
    isDeleting,
    onCancel: () => { calls.cancel += 1; },
    onConfirm: () => { calls.confirm += 1; },
  });
  return {
    calls,
    root: findElement(tree, AlertDialog)!,
    action: findElement(tree, AlertDialogAction)!,
    cancel: findElement(tree, AlertDialogCancel)!,
  };
}

const clickEvent = () => {
  const event = { defaultPrevented: false, preventDefault() { event.defaultPrevented = true; } };
  return event;
};

test('confirmar não deixa o Radix fechar o diálogo antes da exclusão terminar', () => {
  const { calls, action } = render(false);
  const event = clickEvent();
  (action.props.onClick as (event: unknown) => void)(event);
  assert.equal(event.defaultPrevented, true, 'AlertDialogAction fecharia o diálogo no clique');
  assert.equal(calls.confirm, 1);
  assert.equal(calls.cancel, 0);
});

test('durante a exclusão o diálogo continua aberto e não exclui de novo', () => {
  const { calls, action, root, cancel } = render(true);
  assert.equal(action.props.disabled, true);
  assert.equal(action.props.children, 'Excluindo...');
  assert.equal(cancel.props.disabled, true);
  (action.props.onClick as (event: unknown) => void)(clickEvent());
  (root.props.onOpenChange as (open: boolean) => void)(false);
  assert.deepEqual(calls, { confirm: 0, cancel: 0 });
});

test('fora da exclusão, fechar o diálogo cancela', () => {
  const { calls, root } = render(false);
  (root.props.onOpenChange as (open: boolean) => void)(false);
  assert.equal(calls.cancel, 1);
});
