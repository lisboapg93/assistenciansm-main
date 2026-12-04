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
import { ImpactList } from "@/components/ImpactConfirmDialog";
import { useDeleteMember, type Member } from "@/hooks/useMembers";
import { useSessions } from "@/hooks/useSessions";
import { getMemberDeletionImpacts } from "@/lib/changeImpact";
import { getMemberDisplayName } from "@/lib/memberDisplay";

interface DeleteMemberDialogProps {
  member: Member | null;
  /** Cadastro completo, para saber a quem cada nome de sessão pertence. */
  members: Member[] | undefined;
  onClose: () => void;
}

export function DeleteMemberDialog({ member, members, onClose }: DeleteMemberDialogProps) {
  const deleteMember = useDeleteMember();
  const sessionsQuery = useSessions(undefined, Boolean(member));
  const impacts = member ? getMemberDeletionImpacts(member, members ?? [], sessionsQuery.data ?? []) : [];

  const handleDelete = () => {
    if (!member || deleteMember.isPending) return;
    deleteMember.mutate(member, { onSettled: onClose });
  };

  return (
    <AlertDialog open={Boolean(member)} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Confirmar exclusão</AlertDialogTitle>
          <AlertDialogDescription>
            Tem certeza que deseja excluir o membro "{member ? getMemberDisplayName(member) : ""}"? Esta ação não pode ser desfeita.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {sessionsQuery.isLoading
          ? <p className="text-sm text-muted-foreground">Verificando sessões que citam este membro...</p>
          : <ImpactList impacts={impacts} />}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleteMember.isPending}>Cancelar</AlertDialogCancel>
          <AlertDialogAction
            onClick={handleDelete}
            disabled={deleteMember.isPending || sessionsQuery.isLoading}
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
          >
            Excluir
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
