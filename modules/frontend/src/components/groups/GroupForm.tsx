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

import React, { useEffect, useRef } from "react";
import { useForm } from "react-hook-form";
import type { Group } from "../../types/group";

interface GroupFormData {
  name: string;
  email: string;
  description?: string;
}

interface GroupFormProps {
  initialData?: Partial<Group>;
  onSubmit: (data: GroupFormData) => void;
  onCancel: () => void;
  isSubmitting: boolean;
  mode: "create" | "edit";
  serverErrors?: { name?: string; email?: string } | null;
}

function isValidEmail(value: string): boolean {
  const email = value.trim();
  if (/\s/.test(email)) return false;
  const parts = email.split("@");
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  return (
    local.length > 0 &&
    domain.includes(".") &&
    !domain.startsWith(".") &&
    !domain.endsWith(".")
  );
}

export function GroupForm({
  initialData,
  onSubmit,
  onCancel,
  isSubmitting,
  mode,
  serverErrors,
}: GroupFormProps) {
  const {
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors },
  } = useForm<GroupFormData>({
    defaultValues: {
      name: initialData?.name ?? "",
      email: initialData?.email ?? "",
      description: initialData?.description ?? "",
    },
  });

  useEffect(() => {
    if (initialData) {
      reset({
        name: initialData.name ?? "",
        email: initialData.email ?? "",
        description: initialData.description ?? "",
      });
    }
  }, [initialData, reset]);

  const staleServerErrors = useRef(serverErrors);

  useEffect(() => {
    if (!serverErrors || serverErrors === staleServerErrors.current) return;
    if (serverErrors.name) {
      setError("name", { type: "server", message: serverErrors.name });
    }
    if (serverErrors.email) {
      setError("email", { type: "server", message: serverErrors.email });
    }
  }, [serverErrors, setError]);

  return (
    <form onSubmit={handleSubmit(onSubmit)} noValidate>
      <div className="mb-3">
        <label className="form-label fw-semibold">
          Group Name <span className="text-danger">*</span>
        </label>
        <input
          className={`form-control ${errors.name ? "is-invalid" : ""}`}
          placeholder="Enter group name"
          {...register("name", { required: "Group name is required" })}
        />
        {errors.name && (
          <div className="invalid-feedback">{errors.name.message}</div>
        )}
      </div>

      <div className="mb-3">
        <label className="form-label fw-semibold">
          Email <span className="text-danger">*</span>
        </label>
        <input
          type="email"
          className={`form-control ${errors.email ? "is-invalid" : ""}`}
          placeholder="group@example.com"
          {...register("email", {
            required: "Email is required",
            validate: (value) =>
              isValidEmail(value) || "Please enter a valid Email.",
          })}
        />
        {errors.email && (
          <div className="invalid-feedback">{errors.email.message}</div>
        )}
      </div>

      <div className="mb-4">
        <label className="form-label fw-semibold">Description</label>
        <textarea
          className="form-control"
          rows={2}
          placeholder="Optional description"
          {...register("description")}
        />
      </div>

      <div className="d-flex justify-content-between align-items-center w-100 gap-2">
        <div className="d-flex align-items-center gap-2">
          {mode === "create" && (
            <button
              type="button"
              className="vds-modal__btn vds-modal__btn--utility"
              onClick={() => reset({ name: "", email: "", description: "" })}
            >
              <i className="bi bi-x-circle me-1" />
              Clear
            </button>
          )}
        </div>

        <div className="d-flex align-items-center gap-2">
          <button
            type="button"
            className="vds-modal__btn vds-modal__btn--secondary"
            onClick={onCancel}
          >
            <i className="bi bi-x-circle me-1" />
            Cancel
          </button>
          <button
            type="submit"
            className="vds-modal__btn vds-modal__btn--primary"
            disabled={isSubmitting}
          >
            {isSubmitting ? (
              <>
                <span className="spinner-border spinner-border-sm me-1" />
                Saving…
              </>
            ) : mode === "create" ? (
              "Create Group"
            ) : (
              "Update Group"
            )}
          </button>
        </div>
      </div>
    </form>
  );
}
