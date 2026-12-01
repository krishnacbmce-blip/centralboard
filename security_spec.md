# Dual-Organization CBMCE & CBVSD Firestore Security Specification

## 1. Data Invariants
1. Strict Multi-Organization Isolation: Every centre, inspection, media item, identity document, certificate, notification, and audit log carries `organization_id` (`cbmce` or `cbvsd`). Organization Admins and Inspection Reviewers assigned to `cbmce` CANNOT read or write `cbvsd` documents and vice versa.
2. Super Admin Exclusivity: Only verified Super Admins (`krishnamondal5452@gmail.com` or active `role == 'super_admin'` in `/roleAssignments/{emailKey}`) can issue final `approved`/`rejected` inspection decisions, issue `/certificates/{certId}`, create or modify `/roleAssignments`, and update both organizations.
3. Director Isolation: Centre Directors can ONLY read their own registered centre (`registeredEmail == request.auth.token.email`), create/edit `'draft'` or `'clarification_required'` inspections for their own centre, capture private identity documents, and download certificates issued to their centre.
4. Immutable Approved/Submitted Snapshots & Audit Logs: Directors cannot modify `status` after submission unless Admin/Super Admin requests clarification; `auditLogs` are append-only (`allow update, delete: if false`).
5. Private Identity Documents: `/centres/{centreId}/identityDocs/{docId}` is strictly isolated to the owning Director, that organization's Admin, and Super Admin—never public.

## 2. Dirty Dozen Adversarial Payloads (Must Return PERMISSION_DENIED)
1. Unauthenticated read or write to `/centres`, `/inspections`, or `/certificates`.
2. Unverified email (`email_verified: false`) attempting any write or read.
3. Cross-organization breach: CBMCE Org Admin attempting to read/update a CBVSD centre or inspection.
4. Privilege escalation: Director or Org Admin writing to `/roleAssignments` to grant themselves `super_admin`.
5. Stage-2 bypass: CBMCE Org Admin attempting to set `status: 'approved'` or write `superAdminDecision` on an inspection.
6. Unauthorized certificate minting: Org Admin or Director attempting to create `/certificates/{certId}`.
7. Organization tampering: Director attempting to change `organization_id` or `centreStatus` on `/centres/{centreId}`.
8. Shadow field injection: Writing undocumented fields onto `/inspections/{id}` or `/centres/{id}`.
9. Identity document leak: User B attempting `get` or `list` on `/centres/{centreA}/identityDocs/{docId}`.
10. Post-submission tampering: Director updating inspection score/ratings after `status == 'submitted'`.
11. Audit log tampering: Any user attempting to update or delete `/auditLogs/{logId}`.
12. Blanket query scraping: Director attempting `list` on `/inspections` without filtering by their own `directorUid`/`directorEmail`.
