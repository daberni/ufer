"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, apiGet } from "@/client/api";
import { invalidate } from "@/client/invalidate";
import { queryKeys } from "@/client/query-keys";
import type { FileImport, UndoneImport } from "./undo-results";

/** The file imports whose bookings Ufer still holds, newest first. */
export function useFileImports() {
  return useQuery({
    queryKey: queryKeys.transactions.fileImports(),
    queryFn: ({ signal }) => apiGet<FileImport[]>("imports/files", undefined, signal)
  });
}

export function useUndoImport() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (id: string) => api<UndoneImport>(`imports/files/${encodeURIComponent(id)}`, undefined, "DELETE"),
    onSettled: () => invalidate(queryClient, [queryKeys.transactions.all(), queryKeys.accounts(), queryKeys.reports.netWorth(), queryKeys.reports.cashFlow()])
  });
}
