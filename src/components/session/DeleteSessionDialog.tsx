import type { MouseEvent } from "react";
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
import { formatSessionDate } from "@/lib/sessionDisplay";
import type { Session } from "@/types/database";

interface DeleteSessionDialogProps {
  session: Session | null;
  isDeleting: boolean;
  onCancel: () => void;
  /** Exclui a sessão; o chamador fecha o diálogo (onCancel/session=null) só após o sucesso. */
  onConfirm: () => void;
}

export function DeleteSessionDialog({ session, isDeleting, onCancel, onConfirm }: DeleteSessionDialogProps) {
  // Durante a exclusão o diálogo não fecha (Esc, clique fora ou Cancelar):
  // o resultado e eventuais erros precisam continuar visíveis.
  const handleOpenChange = (open: boolean) => {
    if (!open && !isDeleting) onCancel();
  };
  // AlertDialogAction é um Close do Radix: sem preventDefault ele fecharia o
  // diálogo no clique, antes de a exclusão terminar.
  const handleConfirm = (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (!isDeleting) onConfirm();
  };

  return (
    <AlertDialog open={!!session} onOpenChange={handleOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Excluir sessão?</AlertDialogTitle>
          <AlertDialogDescription>
            Esta ação não pode ser desfeita. A sessão
            {session && (
              <>
                {" "}de{" "}
                {formatSessionDate(session.date)}{" "}
                ({session.type})
              </>
            )}{" "}
            será removida permanentemente do histórico.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isDeleting}>Cancelar</AlertDialogCancel>
          <AlertDialogAction
            onClick={handleConfirm}
            disabled={isDeleting}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            {isDeleting ? "Excluindo..." : "Excluir"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
