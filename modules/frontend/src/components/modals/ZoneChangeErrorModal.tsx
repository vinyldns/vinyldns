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

import React, { useEffect } from "react";

export interface ZoneChangeErrorModalProps {
  isOpen: boolean;
  message: string;
  onClose: () => void;
}

export function ZoneChangeErrorModal({
  isOpen,
  message,
  onClose,
}: ZoneChangeErrorModalProps) {
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="modal d-block"
      style={{ backgroundColor: "rgba(0,0,0,0.55)" }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="zone-change-error-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal-dialog modal-dialog-centered modal-lg"
        style={{ maxWidth: "640px" }}
      >
        <div className="modal-content">
          <div className="rhm-header">
            <div className="d-flex align-items-center justify-content-between gap-3 min-h-100">
              <h5
                id="zone-change-error-title"
                className="m-0 fw-semibold text-white d-flex align-items-center gap-2"
              >
                <i className="bi bi-exclamation-triangle-fill" />
                Zone Change Error
              </h5>
              <button
                type="button"
                aria-label="Close"
                title="Close"
                onClick={onClose}
                className="rhm-header-btn"
              >
                <i
                  className="rhm-close-icon bi bi-x-lg"
                  style={{ fontSize: "0.85rem" }}
                />
              </button>
            </div>
          </div>
          <div className="modal-body">
            <div
              className="alert alert-danger mb-0"
              role="alert"
              style={{
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
                maxHeight: "50vh",
                overflowY: "auto",
              }}
            >
              {message}
            </div>
          </div>
          <div className="modal-footer d-flex justify-content-end align-items-center w-100">
            <button
              type="button"
              className="vds-modal__btn vds-modal__btn--secondary"
              onClick={onClose}
            >
              <i className="bi bi-x-circle me-1" />
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
