import { AlertTriangle } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type { ChangeImpacts } from "@/lib/changeImpact";

/** Lista de consequências de uma alteração, para usar dentro de um diálogo. */
export function ImpactList({ impacts }: { impacts: ChangeImpacts }) {
  if (impacts.length === 0) return null;

  return (
    <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
      <p className="mb-2 flex items-center gap-2 font-medium">
        <AlertTriangle className="h-4 w-4 text-amber-600" />
        Esta alteração terá impacto:
      </p>
      <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
        {impacts.map((impact) => <li key={impact}>{impact}</li>)}
      </ul>
    </div>
  );
}

interface ImpactConfirmDialogProps {
  impacts: ChangeImpacts | null;
  onCancel: () => void;
  onConfirm: () => void;
  isPending?: boolean;
}

/**
 * Aviso antes de salvar uma alteração com consequências. Aberto enquanto
 * `impacts` não for nulo; quem chama só o abre quando a lista tem itens.
 */
export function ImpactConfirmDialog({ impacts, onCancel, onConfirm, isPending }: ImpactConfirmDialogProps) {
  return (
    <AlertDialog open={impacts !== null} onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Confirmar alteração</AlertDialogTitle>
          <AlertDialogDescription>Revise o que muda ao salvar.</AlertDialogDescription>
        </AlertDialogHeader>
        <ImpactList impacts={impacts ?? []} />
        <p className="text-sm">Deseja continuar com a alteração?</p>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>Cancelar</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm} disabled={isPending}>
            Continuar
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
