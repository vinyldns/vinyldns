/*
 * Copyright 2018 Comcast Cable Communications Management, LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { useState, useCallback, useRef } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { groupsService } from "../services/groupsService";
import { usePaging } from "./usePaging";
import { useAlerts } from "../contexts/AlertContext";
import type { Group } from "../types/group";
import type { PagingState } from "../types/common";

export interface GroupFieldErrors {
  name?: string;
  email?: string;
}

type GroupError = {
  response?: {
    data?: string | { errors?: string[] };
    statusText?: string;
    status?: number;
  };
};

function getServerMessages(error: GroupError): string[] {
  const data = error.response?.data;
  if (
    data &&
    typeof data === "object" &&
    "errors" in data &&
    Array.isArray(data.errors)
  ) {
    return data.errors;
  }
  if (typeof data === "string") return [data.replace(/^"|"$/g, "")];
  return [];
}

function getFieldErrors(error: GroupError): GroupFieldErrors | null {
  const status = error.response?.status;
  if (status !== 400 && status !== 409) return null;
  const messages = getServerMessages(error);
  if (messages.length === 0) return null;
  const fieldErrors: GroupFieldErrors = {};
  for (const message of messages) {
    const lower = message.toLowerCase();
    if (lower.includes("email")) {
      fieldErrors.email ??= message;
    } else if (lower.includes("name")) {
      fieldErrors.name ??= message;
    } else {
      return null; 
    }
  }
  return fieldErrors;
}

function getErrorMessage(error: GroupError): string {
  const status = error.response?.status ?? 0;
  const statusText = error.response?.statusText ?? "Unknown";
  const data = error.response?.data;
  let msg = `HTTP ${status} (${statusText}): `;
  if (
    data &&
    typeof data === "object" &&
    "errors" in data &&
    Array.isArray(data.errors)
  ) {
    msg += data.errors.join("\n");
  } else if (typeof data === "string") {
    msg += data.replace(/^"|"$/g, "");
  }
  return msg;
}

export function useGroups(
  ignoreAccess = false,
  query = "",
  initialPaging?: PagingState,
) {
  const [roleFilter, setRoleFilterState] = useState<number | undefined>(
    undefined,
  );
  const lastRoleFilter = useRef<number | undefined>(undefined);
  const {
    paging,
    nextPageUpdate,
    prevPageUpdate,
    getPrevStartFrom,
    resetPaging,
    nextPageEnabled,
    prevPageEnabled,
    getPanelTitle,
  } = usePaging(100, initialPaging);
  const { addAlert } = useAlerts();
  const queryClient = useQueryClient();
  const [groupFieldErrors, setGroupFieldErrors] =
    useState<GroupFieldErrors | null>(null);
  const clearGroupFieldErrors = useCallback(
    () => setGroupFieldErrors(null),
    [],
  );

  const { data, isLoading, isFetching } = useQuery({
    queryKey: ["groups", ignoreAccess, query, roleFilter, paging.next],
    staleTime: 0,
    queryFn: async () => {
      const res = await groupsService.getGroupsAbridged(
        paging.maxItems,
        paging.next as string | undefined,
        ignoreAccess,
        query,
        roleFilter,
      );
      return res.data;
    },
  });

  const createGroupMutation = useMutation({
    mutationFn: (group: Partial<Group>) => groupsService.createGroup(group),
    onMutate: () => setGroupFieldErrors(null),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["groups"] });
      void queryClient.invalidateQueries({ queryKey: ["groups-count"] });
      addAlert("success", "Group created successfully");
    },
    onError: (err: unknown) => {
      const fieldErrors = getFieldErrors(err as GroupError);
      if (fieldErrors) {
        setGroupFieldErrors(fieldErrors);
        return;
      }
      addAlert("danger", getErrorMessage(err as GroupError));
    },
  });

  const updateGroupMutation = useMutation({
    mutationFn: ({ id, group }: { id: string; group: Partial<Group> }) =>
      groupsService.updateGroup(id, group),
    onMutate: () => setGroupFieldErrors(null),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["groups"] });
      void queryClient.invalidateQueries({ queryKey: ["groups-count"] });
      addAlert("success", "Group updated successfully");
    },
    onError: (err: unknown) => {
      const fieldErrors = getFieldErrors(err as GroupError);
      if (fieldErrors) {
        setGroupFieldErrors(fieldErrors);
        return;
      }
      addAlert("danger", getErrorMessage(err as GroupError));
    },
  });

  const deleteGroupMutation = useMutation({
    mutationFn: (id: string) => groupsService.deleteGroup(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["groups"] });
      void queryClient.invalidateQueries({ queryKey: ["groups-count"] });
      addAlert("success", "Group deleted successfully");
    },
    onError: (err: unknown) => {
      addAlert(
        "danger",
        getErrorMessage(err as Parameters<typeof getErrorMessage>[0]),
      );
    },
  });

  const nextPage = useCallback(() => {
    nextPageUpdate(data?.groups?.length ?? 0, data?.nextId);
  }, [data, nextPageUpdate]);

  const prevPage = useCallback(() => {
    prevPageUpdate(getPrevStartFrom());
  }, [prevPageUpdate, getPrevStartFrom]);

  return {
    groups: data?.groups ?? [],
    isLoading,
    isFetching,
    nextPage,
    prevPage,
    nextPageEnabled: Boolean(data?.nextId),
    prevPageEnabled,
    getPanelTitle,
    pageNum: paging.pageNum,
    paging,
    resetPaging,
    roleFilter,
    setRoleFilter: (f: number | undefined) => {
      if (lastRoleFilter.current === f) return;
      lastRoleFilter.current = f;
      setRoleFilterState(f);
      resetPaging();
    },
    createGroup: createGroupMutation.mutate,
    updateGroup: updateGroupMutation.mutate,
    deleteGroup: deleteGroupMutation.mutate,
    groupFieldErrors,
    clearGroupFieldErrors,
    isCreating: createGroupMutation.isPending,
    isUpdating: updateGroupMutation.isPending,
    isDeleting: deleteGroupMutation.isPending,
  };
}
