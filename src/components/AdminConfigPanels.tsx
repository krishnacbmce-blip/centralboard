import { useState } from 'react';
import { Eye, Plus, Save, Trash2 } from 'lucide-react';
import {
  DocumentRequirementConfig,
  DynamicFieldType,
  DynamicFormField,
  EquipmentFieldConfig,
  LabTemplateConfig,
  OrganizationConfig,
  PhotoRequirementRule,
  TermsClause,
} from '../types/dualOrg';

interface AdminConfigPanelsProps {
  activeSection: string;
  org: OrganizationConfig;
  canEditConfig: boolean;
  onSaveOrg: (updated: OrganizationConfig, auditDetails: string) => Promise<void>;
}

export function AdminConfigPanels({
  activeSection,
  org,
  canEditConfig,
  onSaveOrg,
}: AdminConfigPanelsProps) {
  const [localOrg, setLocalOrg] = useState<OrganizationConfig>(org);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [showFormPreview, setShowFormPreview] = useState(false);

  // Keep synced when org switches
  if (localOrg.id !== org.id) {
    setLocalOrg(org);
  }

  const commitSave = async (next: OrganizationConfig, auditDetails: string) => {
    setSaving(true);
    setStatusMsg(null);
    try {
      await onSaveOrg(next, auditDetails);
      setLocalOrg(next);
      setStatusMsg('Saved to Firestore & applied live without rebuild.');
    } finally {
      setSaving(false);
    }
  };

  if (!canEditConfig) {
    return (
      <div className="bg-amber-50 border border-amber-200 rounded-xl p-5 text-xs text-amber-950 font-semibold">
        Reviewer accounts have read-only inspection verification access. Organization configuration requires Org Admin or Super Admin role.
      </div>
    );
  }

  // 2. Organization Settings (Branding Manager)
  if (activeSection === 'org_settings') {
    const cfg = localOrg.config;
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Organization Branding &amp; Theme Settings — {org.shortName}
            </h2>
            <p className="text-xs text-slate-500">
              Changes reflect immediately across Director Portal, A4 PDF headers/footers, Email templates, and Certificates.
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() =>
              commitSave(localOrg, `Updated branding & theme settings for ${org.shortName}`)
            }
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0B1F3A] text-white text-xs font-bold cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : 'Save Organization Settings'}
          </button>
        </div>

        {statusMsg && (
          <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-800 font-semibold">
            {statusMsg}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
          <div>
            <label className="font-semibold text-slate-700 block mb-1">Full Organization Name</label>
            <input
              value={cfg.fullName}
              onChange={(e) =>
                setLocalOrg({
                  ...localOrg,
                  fullName: e.target.value,
                  config: { ...cfg, fullName: e.target.value },
                })
              }
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
          </div>
          <div>
            <label className="font-semibold text-slate-700 block mb-1">Short Name</label>
            <input
              value={cfg.shortName}
              onChange={(e) =>
                setLocalOrg({
                  ...localOrg,
                  shortName: e.target.value,
                  config: { ...cfg, shortName: e.target.value },
                })
              }
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
          </div>
          <div>
            <label className="font-semibold text-slate-700 block mb-1">Logo Image URL</label>
            <input
              value={cfg.logoUrl}
              onChange={(e) =>
                setLocalOrg({
                  ...localOrg,
                  logoUrl: e.target.value,
                  config: { ...cfg, logoUrl: e.target.value },
                })
              }
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
          </div>
          <div>
            <label className="font-semibold text-slate-700 block mb-1">Official Website</label>
            <input
              value={cfg.website}
              onChange={(e) =>
                setLocalOrg({
                  ...localOrg,
                  website: e.target.value,
                  config: { ...cfg, website: e.target.value },
                })
              }
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
          </div>
          <div>
            <label className="font-semibold text-slate-700 block mb-1">Admin Notification Email</label>
            <input
              value={cfg.email}
              onChange={(e) =>
                setLocalOrg({ ...localOrg, config: { ...cfg, email: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
          </div>
          <div>
            <label className="font-semibold text-slate-700 block mb-1">Official Contact Number</label>
            <input
              value={cfg.contactNumber}
              onChange={(e) =>
                setLocalOrg({ ...localOrg, config: { ...cfg, contactNumber: e.target.value } })
              }
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
          </div>
          <div>
            <label className="font-semibold text-slate-700 block mb-1">Primary Brand Color (Hex)</label>
            <input
              type="color"
              value={cfg.primaryColor}
              onChange={(e) =>
                setLocalOrg({
                  ...localOrg,
                  config: {
                    ...cfg,
                    primaryColor: e.target.value,
                    pdfTheme: { ...cfg.pdfTheme, primaryHex: e.target.value },
                  },
                })
              }
              className="w-full h-9 rounded-lg border border-slate-300 cursor-pointer"
            />
          </div>
          <div>
            <label className="font-semibold text-slate-700 block mb-1">Accent Color (Hex)</label>
            <input
              type="color"
              value={cfg.accentColor}
              onChange={(e) =>
                setLocalOrg({
                  ...localOrg,
                  config: {
                    ...cfg,
                    accentColor: e.target.value,
                    pdfTheme: { ...cfg.pdfTheme, accentHex: e.target.value },
                  },
                })
              }
              className="w-full h-9 rounded-lg border border-slate-300 cursor-pointer"
            />
          </div>
          <div>
            <label className="font-semibold text-slate-700 block mb-1">
              Default Geofence Radius (Meters)
            </label>
            <input
              type="number"
              min={10}
              max={5000}
              value={cfg.defaultGpsRadiusMeters}
              onChange={(e) =>
                setLocalOrg({
                  ...localOrg,
                  config: { ...cfg, defaultGpsRadiusMeters: Number(e.target.value || 50) },
                })
              }
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
          </div>
          <div>
            <label className="font-semibold text-slate-700 block mb-1">Inspection ID Prefix</label>
            <input
              value={cfg.docNumberFormat.inspectionPrefix}
              onChange={(e) =>
                setLocalOrg({
                  ...localOrg,
                  config: {
                    ...cfg,
                    docNumberFormat: {
                      ...cfg.docNumberFormat,
                      inspectionPrefix: e.target.value,
                    },
                  },
                })
              }
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
          </div>
          <div>
            <label className="font-semibold text-slate-700 block mb-1">Certificate ID Prefix</label>
            <input
              value={cfg.docNumberFormat.certificatePrefix}
              onChange={(e) =>
                setLocalOrg({
                  ...localOrg,
                  config: {
                    ...cfg,
                    docNumberFormat: {
                      ...cfg.docNumberFormat,
                      certificatePrefix: e.target.value,
                    },
                  },
                })
              }
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
          </div>
          <div>
            <label className="font-semibold text-slate-700 block mb-1">Certificate Signatory Name</label>
            <input
              value={cfg.certificateTheme.authorizedSignatoryName}
              onChange={(e) =>
                setLocalOrg({
                  ...localOrg,
                  config: {
                    ...cfg,
                    certificateTheme: {
                      ...cfg.certificateTheme,
                      authorizedSignatoryName: e.target.value,
                    },
                  },
                })
              }
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <label className="font-semibold text-slate-700 block mb-1">PDF Header Title &amp; Footer Branding</label>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <input
                value={cfg.pdfTheme.headerTitle}
                onChange={(e) =>
                  setLocalOrg({
                    ...localOrg,
                    config: {
                      ...cfg,
                      pdfTheme: { ...cfg.pdfTheme, headerTitle: e.target.value },
                    },
                  })
                }
                placeholder="PDF Header Title"
                className="w-full px-3 py-2 rounded-lg border border-slate-300"
              />
              <input
                value={cfg.pdfTheme.footerConfidentialNote}
                onChange={(e) =>
                  setLocalOrg({
                    ...localOrg,
                    config: {
                      ...cfg,
                      pdfTheme: { ...cfg.pdfTheme, footerConfidentialNote: e.target.value },
                    },
                  })
                }
                placeholder="PDF Footer Branding"
                className="w-full px-3 py-2 rounded-lg border border-slate-300"
              />
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 10. Equipment Configuration
  if (activeSection === 'equipment_config') {
    const fields = localOrg.config.equipmentFields;
    const addField = () => {
      const next: EquipmentFieldConfig = {
        id: `eq_${Date.now()}`,
        key: `custom_eq_${Date.now()}`,
        label: 'New Equipment Item',
        type: 'yes_no',
        required: true,
        requiresPhotoOnYes: true,
        noReasonRequired: true,
        yesSubFields: [
          { key: 'quantity', label: 'Quantity', type: 'number' },
          { key: 'condition', label: 'Condition', type: 'text' },
        ],
        order: fields.length + 1,
        active: true,
      };
      setLocalOrg({
        ...localOrg,
        config: { ...localOrg.config, equipmentFields: [...fields, next] },
      });
    };

    return (
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Equipment Configuration ({org.shortName})
            </h2>
            <p className="text-xs text-slate-500">
              Configure Yes/No equipment fields, conditional photo triggers, and mandatory unavailability reasons.
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={addField}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 text-xs font-bold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Add Equipment Field
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() =>
                commitSave(localOrg, `Updated Equipment Configuration for ${org.shortName}`)
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0B1F3A] text-white text-xs font-bold cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" /> Save Changes
            </button>
          </div>
        </div>
        {statusMsg && (
          <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-800 font-semibold">
            {statusMsg}
          </div>
        )}
        <div className="space-y-3">
          {fields.map((f) => (
            <div
              key={f.id}
              className="border border-slate-200 rounded-xl p-3.5 grid grid-cols-1 md:grid-cols-5 gap-3 items-center text-xs bg-slate-50/40"
            >
              <input
                value={f.label}
                onChange={(e) =>
                  setLocalOrg({
                    ...localOrg,
                    config: {
                      ...localOrg.config,
                      equipmentFields: fields.map((item) =>
                        item.id === f.id ? { ...item, label: e.target.value } : item
                      ),
                    },
                  })
                }
                className="md:col-span-2 px-3 py-2 rounded-lg border border-slate-300 bg-white font-semibold"
              />
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={Boolean(f.requiresPhotoOnYes)}
                  onChange={(e) =>
                    setLocalOrg({
                      ...localOrg,
                      config: {
                        ...localOrg.config,
                        equipmentFields: fields.map((item) =>
                          item.id === f.id
                            ? { ...item, requiresPhotoOnYes: e.target.checked }
                            : item
                        ),
                      },
                    })
                  }
                />
                Photo on YES
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={f.active}
                  onChange={(e) =>
                    setLocalOrg({
                      ...localOrg,
                      config: {
                        ...localOrg.config,
                        equipmentFields: fields.map((item) =>
                          item.id === f.id ? { ...item, active: e.target.checked } : item
                        ),
                      },
                    })
                  }
                />
                Active
              </label>
              <button
                type="button"
                onClick={() =>
                  setLocalOrg({
                    ...localOrg,
                    config: {
                      ...localOrg.config,
                      equipmentFields: fields.filter((item) => item.id !== f.id),
                    },
                  })
                }
                className="text-red-700 font-semibold hover:underline justify-self-end cursor-pointer"
              >
                Delete
              </button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 11. Lab Configuration
  if (activeSection === 'lab_config') {
    const labs = localOrg.config.labConfigs;
    const addLab = () => {
      const next: LabTemplateConfig = {
        id: `${org.id}_lab_${Date.now()}`,
        labName: 'New Specialized Lab',
        associatedCourse: 'Diploma / Skill Course',
        description: 'Custom lab configuration',
        requiredEquipment: 'Standard practical workstations',
        minEquipmentQuantity: 5,
        minSeatingCapacity: 10,
        checklist: ['Safety check passed', 'Equipment operational'],
        photoRequired: true,
        mandatory: false,
        active: true,
      };
      setLocalOrg({
        ...localOrg,
        config: { ...localOrg.config, labConfigs: [...labs, next] },
      });
    };

    return (
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Lab &amp; Course Configuration ({org.shortName})
            </h2>
            <p className="text-xs text-slate-500">
              Add or customize vocational &amp; computer labs, minimum seating/equipment thresholds, and checklists.
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={addLab}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 text-xs font-bold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Add Lab Type
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() =>
                commitSave(localOrg, `Updated Lab Configuration for ${org.shortName}`)
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0B1F3A] text-white text-xs font-bold cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" /> Save Changes
            </button>
          </div>
        </div>
        {statusMsg && (
          <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-800 font-semibold">
            {statusMsg}
          </div>
        )}
        <div className="space-y-3">
          {labs.map((lab) => (
            <div
              key={lab.id}
              className="border border-slate-200 rounded-xl p-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-center text-xs bg-slate-50/40"
            >
              <input
                value={lab.labName}
                onChange={(e) =>
                  setLocalOrg({
                    ...localOrg,
                    config: {
                      ...localOrg.config,
                      labConfigs: labs.map((l) =>
                        l.id === lab.id ? { ...l, labName: e.target.value } : l
                      ),
                    },
                  })
                }
                placeholder="Lab Name"
                className="lg:col-span-2 px-2.5 py-1.5 rounded border border-slate-300 bg-white font-semibold"
              />
              <input
                value={lab.associatedCourse}
                onChange={(e) =>
                  setLocalOrg({
                    ...localOrg,
                    config: {
                      ...localOrg.config,
                      labConfigs: labs.map((l) =>
                        l.id === lab.id ? { ...l, associatedCourse: e.target.value } : l
                      ),
                    },
                  })
                }
                placeholder="Associated Course"
                className="lg:col-span-2 px-2.5 py-1.5 rounded border border-slate-300 bg-white"
              />
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={lab.active}
                  onChange={(e) =>
                    setLocalOrg({
                      ...localOrg,
                      config: {
                        ...localOrg.config,
                        labConfigs: labs.map((l) =>
                          l.id === lab.id ? { ...l, active: e.target.checked } : l
                        ),
                      },
                    })
                  }
                />
                Active
              </label>
              <button
                type="button"
                onClick={() =>
                  setLocalOrg({
                    ...localOrg,
                    config: {
                      ...localOrg.config,
                      labConfigs: labs.filter((l) => l.id !== lab.id),
                    },
                  })
                }
                className="text-red-700 font-semibold hover:underline justify-self-end cursor-pointer"
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 12. Photo Requirements Manager
  if (activeSection === 'photo_requirements') {
    const rules = localOrg.config.photoRequirements;
    const addRule = () => {
      const next: PhotoRequirementRule = {
        id: `photo_rule_${Date.now()}`,
        key: `custom_photo_${Date.now()}`,
        name: 'New Live Camera Photo Category',
        description: 'Capture live evidence photo on premises.',
        instructions: 'Ensure adequate lighting and focus.',
        mandatory: false,
        minCount: 0,
        maxCount: 2,
        section: 'CENTRE',
        displayOrder: rules.length + 1,
        active: true,
      };
      setLocalOrg({
        ...localOrg,
        config: { ...localOrg.config, photoRequirements: [...rules, next] },
      });
    };

    return (
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Photo Requirements Manager ({org.shortName})
            </h2>
            <p className="text-xs text-slate-500">
              Configure mandatory/optional live camera categories, instructions, min/max counts, and sections.
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={addRule}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 text-xs font-bold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Add Photo Category
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() =>
                commitSave(localOrg, `Updated Photo Requirements for ${org.shortName}`)
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0B1F3A] text-white text-xs font-bold cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" /> Save Rules
            </button>
          </div>
        </div>
        {statusMsg && (
          <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-800 font-semibold">
            {statusMsg}
          </div>
        )}
        <div className="space-y-2.5">
          {rules.map((r) => (
            <div
              key={r.id}
              className="border border-slate-200 rounded-xl p-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-center text-xs bg-slate-50/40"
            >
              <input
                value={r.name}
                onChange={(e) =>
                  setLocalOrg({
                    ...localOrg,
                    config: {
                      ...localOrg.config,
                      photoRequirements: rules.map((item) =>
                        item.id === r.id ? { ...item, name: e.target.value } : item
                      ),
                    },
                  })
                }
                className="lg:col-span-2 px-2.5 py-1.5 rounded border border-slate-300 bg-white font-semibold"
              />
              <select
                value={r.section}
                onChange={(e) =>
                  setLocalOrg({
                    ...localOrg,
                    config: {
                      ...localOrg.config,
                      photoRequirements: rules.map((item) =>
                        item.id === r.id
                          ? {
                              ...item,
                              section: e.target.value as PhotoRequirementRule['section'],
                            }
                          : item
                      ),
                    },
                  })
                }
                className="px-2.5 py-1.5 rounded border border-slate-300 bg-white"
              >
                {['CENTRE', 'OFFICE', 'COMPUTER LAB', 'DIRECTOR', 'EQUIPMENT', 'LABS'].map(
                  (s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  )
                )}
              </select>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={r.mandatory}
                  onChange={(e) =>
                    setLocalOrg({
                      ...localOrg,
                      config: {
                        ...localOrg.config,
                        photoRequirements: rules.map((item) =>
                          item.id === r.id
                            ? {
                                ...item,
                                mandatory: e.target.checked,
                                minCount: e.target.checked ? Math.max(1, item.minCount) : 0,
                              }
                            : item
                        ),
                      },
                    })
                  }
                />
                Mandatory
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={r.active}
                  onChange={(e) =>
                    setLocalOrg({
                      ...localOrg,
                      config: {
                        ...localOrg.config,
                        photoRequirements: rules.map((item) =>
                          item.id === r.id ? { ...item, active: e.target.checked } : item
                        ),
                      },
                    })
                  }
                />
                Active
              </label>
              <button
                type="button"
                onClick={() =>
                  setLocalOrg({
                    ...localOrg,
                    config: {
                      ...localOrg.config,
                      photoRequirements: rules.filter((item) => item.id !== r.id),
                    },
                  })
                }
                className="text-red-700 font-semibold hover:underline justify-self-end cursor-pointer"
              >
                Delete
              </button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 13. Document Requirements Manager
  if (activeSection === 'doc_requirements') {
    const docs = localOrg.config.documentRequirements;
    const addDocRule = () => {
      const next: DocumentRequirementConfig = {
        id: `doc_${Date.now()}`,
        key: `doc_custom_${Date.now()}`,
        name: 'New Supporting Identity / Centre Document',
        mandatory: false,
        requireFrontAndBack: false,
        maskIdInGeneralPdf: true,
        retentionDays: 365,
        verificationRule: 'Captured via live camera.',
        active: true,
      };
      setLocalOrg({
        ...localOrg,
        config: { ...localOrg.config, documentRequirements: [...docs, next] },
      });
    };
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Identity &amp; Document Requirements ({org.shortName})
            </h2>
            <p className="text-xs text-slate-500">
              Configure Aadhaar, Voter ID, and custom verification document rules (all private &amp; masked in general PDFs).
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={addDocRule}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 text-xs font-bold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Add Doc Type
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() =>
                commitSave(localOrg, `Updated Document Requirements for ${org.shortName}`)
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0B1F3A] text-white text-xs font-bold cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" /> Save Rules
            </button>
          </div>
        </div>
        {statusMsg && (
          <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-800 font-semibold">
            {statusMsg}
          </div>
        )}
        <div className="space-y-2.5">
          {docs.map((d) => (
            <div
              key={d.id}
              className="border border-slate-200 rounded-xl p-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 items-center text-xs bg-slate-50/40"
            >
              <input
                value={d.name}
                onChange={(e) =>
                  setLocalOrg({
                    ...localOrg,
                    config: {
                      ...localOrg.config,
                      documentRequirements: docs.map((item) =>
                        item.id === d.id ? { ...item, name: e.target.value } : item
                      ),
                    },
                  })
                }
                className="lg:col-span-2 px-2.5 py-1.5 rounded border border-slate-300 bg-white font-semibold"
              />
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={d.mandatory}
                  onChange={(e) =>
                    setLocalOrg({
                      ...localOrg,
                      config: {
                        ...localOrg.config,
                        documentRequirements: docs.map((item) =>
                          item.id === d.id ? { ...item, mandatory: e.target.checked } : item
                        ),
                      },
                    })
                  }
                />
                Mandatory
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={d.requireFrontAndBack}
                  onChange={(e) =>
                    setLocalOrg({
                      ...localOrg,
                      config: {
                        ...localOrg.config,
                        documentRequirements: docs.map((item) =>
                          item.id === d.id
                            ? { ...item, requireFrontAndBack: e.target.checked }
                            : item
                        ),
                      },
                    })
                  }
                />
                Front &amp; Back
              </label>
              <button
                type="button"
                onClick={() =>
                  setLocalOrg({
                    ...localOrg,
                    config: {
                      ...localOrg.config,
                      documentRequirements: docs.filter((item) => item.id !== d.id),
                    },
                  })
                }
                className="text-red-700 font-semibold hover:underline justify-self-end cursor-pointer"
              >
                Remove
              </button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 14. Terms & Conditions Manager
  if (activeSection === 'terms_manager') {
    const terms = localOrg.config.terms;
    const addClause = () => {
      const next: TermsClause = {
        id: `${org.id}_tc_${Date.now()}`,
        order: terms.clauses.length + 1,
        title: 'New Compliance Clause',
        text: 'Enter binding declaration clause text here.',
        mandatory: true,
        enabled: true,
      };
      setLocalOrg({
        ...localOrg,
        config: {
          ...localOrg.config,
          terms: { ...terms, clauses: [...terms.clauses, next] },
        },
      });
    };

    return (
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Dynamic Terms &amp; Conditions Manager ({org.shortName})
            </h2>
            <p className="text-xs text-slate-500">
              Publish versioned clauses independently per organization.
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={addClause}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 text-xs font-bold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Add Clause
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() =>
                commitSave(
                  {
                    ...localOrg,
                    config: {
                      ...localOrg.config,
                      terms: { ...terms, publishedAt: new Date().toISOString() },
                    },
                  },
                  `Published Terms & Conditions ${terms.version} for ${org.shortName}`
                )
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0B1F3A] text-white text-xs font-bold cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" /> Publish Version
            </button>
          </div>
        </div>
        {statusMsg && (
          <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-800 font-semibold">
            {statusMsg}
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div>
            <label className="font-semibold text-slate-700 block mb-1">Version Tag</label>
            <input
              value={terms.version}
              onChange={(e) =>
                setLocalOrg({
                  ...localOrg,
                  config: { ...localOrg.config, terms: { ...terms, version: e.target.value } },
                })
              }
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
          </div>
          <div>
            <label className="font-semibold text-slate-700 block mb-1">Effective Date</label>
            <input
              type="date"
              value={terms.effectiveDate}
              onChange={(e) =>
                setLocalOrg({
                  ...localOrg,
                  config: {
                    ...localOrg.config,
                    terms: { ...terms, effectiveDate: e.target.value },
                  },
                })
              }
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
          </div>
        </div>

        <div className="space-y-3">
          {terms.clauses.map((c) => (
            <div
              key={c.id}
              className="border border-slate-200 rounded-xl p-3.5 space-y-2 text-xs bg-slate-50/40"
            >
              <div className="flex items-center justify-between gap-2">
                <input
                  value={c.title}
                  onChange={(e) =>
                    setLocalOrg({
                      ...localOrg,
                      config: {
                        ...localOrg.config,
                        terms: {
                          ...terms,
                          clauses: terms.clauses.map((item) =>
                            item.id === c.id ? { ...item, title: e.target.value } : item
                          ),
                        },
                      },
                    })
                  }
                  className="flex-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white font-bold"
                />
                <label className="inline-flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={c.enabled}
                    onChange={(e) =>
                      setLocalOrg({
                        ...localOrg,
                        config: {
                          ...localOrg.config,
                          terms: {
                            ...terms,
                            clauses: terms.clauses.map((item) =>
                              item.id === c.id ? { ...item, enabled: e.target.checked } : item
                            ),
                          },
                        },
                      })
                    }
                  />
                  Enabled
                </label>
                <button
                  type="button"
                  onClick={() =>
                    setLocalOrg({
                      ...localOrg,
                      config: {
                        ...localOrg.config,
                        terms: {
                          ...terms,
                          clauses: terms.clauses.filter((item) => item.id !== c.id),
                        },
                      },
                    })
                  }
                  className="text-red-700 font-semibold hover:underline cursor-pointer"
                >
                  Delete
                </button>
              </div>
              <textarea
                rows={2}
                value={c.text}
                onChange={(e) =>
                  setLocalOrg({
                    ...localOrg,
                    config: {
                      ...localOrg.config,
                      terms: {
                        ...terms,
                        clauses: terms.clauses.map((item) =>
                          item.id === c.id ? { ...item, text: e.target.value } : item
                        ),
                      },
                    },
                  })
                }
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white"
              />
            </div>
          ))}
        </div>
      </div>
    );
  }

  // 15. Dynamic Form Builder
  if (activeSection === 'form_builder') {
    const fields = localOrg.config.customFormFields;
    const addCustomField = () => {
      const next: DynamicFormField = {
        id: `cf_${Date.now()}`,
        section: 'Infrastructure',
        key: `field_${Date.now()}`,
        label: 'Custom Verification Question',
        description: '',
        type: 'text',
        required: false,
        options: ['Option A', 'Option B'],
        visible: true,
        order: fields.length + 1,
      };
      setLocalOrg({
        ...localOrg,
        config: { ...localOrg.config, customFormFields: [...fields, next] },
      });
    };

    return (
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Dynamic Form Builder ({org.shortName} • Live v{localOrg.config.formVersion})
            </h2>
            <p className="text-xs text-slate-500">
              Add custom questions without code changes. Publishing bumps form version while keeping old drafts compatible.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setShowFormPreview((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 text-xs font-bold cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5" /> {showFormPreview ? 'Hide Preview' : 'Preview Form'}
            </button>
            <button
              type="button"
              onClick={addCustomField}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 text-xs font-bold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Add Field
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() =>
                commitSave(
                  {
                    ...localOrg,
                    config: {
                      ...localOrg.config,
                      formVersion: localOrg.config.formVersion + 1,
                    },
                  },
                  `Published Dynamic Form v${localOrg.config.formVersion + 1} for ${org.shortName}`
                )
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0B1F3A] text-white text-xs font-bold cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" /> Publish New Version
            </button>
          </div>
        </div>

        {statusMsg && (
          <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-800 font-semibold">
            {statusMsg}
          </div>
        )}

        {showFormPreview && (
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2 text-xs">
            <div className="font-bold text-slate-900">Director View Preview</div>
            {fields.length === 0 ? (
              <div className="text-slate-500">No custom fields configured yet.</div>
            ) : (
              fields
                .filter((f) => f.visible)
                .map((f) => (
                  <div key={f.id} className="bg-white border border-slate-200 rounded-lg p-2.5">
                    <span className="font-semibold">
                      [{f.section}] {f.label} ({f.type}) {f.required ? '*' : ''}
                    </span>
                  </div>
                ))
            )}
          </div>
        )}

        <div className="space-y-3">
          {fields.length === 0 ? (
            <div className="text-xs text-slate-500 border border-dashed border-slate-300 rounded-xl p-6 text-center">
              No custom fields added for {org.shortName} yet. Click &ldquo;Add Field&rdquo; above to extend the inspection form.
            </div>
          ) : (
            fields.map((cf) => (
              <div
                key={cf.id}
                className="border border-slate-200 rounded-xl p-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-center text-xs bg-slate-50/40"
              >
                <input
                  value={cf.section}
                  onChange={(e) =>
                    setLocalOrg({
                      ...localOrg,
                      config: {
                        ...localOrg.config,
                        customFormFields: fields.map((item) =>
                          item.id === cf.id ? { ...item, section: e.target.value } : item
                        ),
                      },
                    })
                  }
                  placeholder="Section"
                  className="px-2.5 py-1.5 rounded border border-slate-300 bg-white"
                />
                <input
                  value={cf.label}
                  onChange={(e) =>
                    setLocalOrg({
                      ...localOrg,
                      config: {
                        ...localOrg.config,
                        customFormFields: fields.map((item) =>
                          item.id === cf.id ? { ...item, label: e.target.value } : item
                        ),
                      },
                    })
                  }
                  placeholder="Field Label"
                  className="lg:col-span-2 px-2.5 py-1.5 rounded border border-slate-300 bg-white font-semibold"
                />
                <select
                  value={cf.type}
                  onChange={(e) =>
                    setLocalOrg({
                      ...localOrg,
                      config: {
                        ...localOrg.config,
                        customFormFields: fields.map((item) =>
                          item.id === cf.id
                            ? { ...item, type: e.target.value as DynamicFieldType }
                            : item
                        ),
                      },
                    })
                  }
                  className="px-2.5 py-1.5 rounded border border-slate-300 bg-white"
                >
                  {['text', 'number', 'yes_no', 'dropdown', 'date', 'remarks'].map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
                <label className="inline-flex items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={cf.required}
                    onChange={(e) =>
                      setLocalOrg({
                        ...localOrg,
                        config: {
                          ...localOrg.config,
                          customFormFields: fields.map((item) =>
                            item.id === cf.id ? { ...item, required: e.target.checked } : item
                          ),
                        },
                      })
                    }
                  />
                  Required
                </label>
                <button
                  type="button"
                  onClick={() =>
                    setLocalOrg({
                      ...localOrg,
                      config: {
                        ...localOrg.config,
                        customFormFields: fields.filter((item) => item.id !== cf.id),
                      },
                    })
                  }
                  className="inline-flex items-center gap-1 text-red-700 font-semibold justify-self-end cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Remove
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    );
  }

  // 16. Draft Retention Settings
  if (activeSection === 'draft_retention') {
    const dr = localOrg.config.draftRetention;
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Draft Retention &amp; Expiry Policy ({org.shortName})
            </h2>
            <p className="text-xs text-slate-500">
              Applies only to unsubmitted drafts. Submitted inspections and official certificates are never deleted by retention rules.
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={() =>
              commitSave(localOrg, `Updated Draft Retention policy for ${org.shortName}`)
            }
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0B1F3A] text-white text-xs font-bold cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" /> Save Retention Policy
          </button>
        </div>

        {statusMsg && (
          <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-800 font-semibold">
            {statusMsg}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-xs">
          <div>
            <label className="font-semibold text-slate-700 block mb-1">Draft Retention Days</label>
            <input
              type="number"
              min={1}
              max={365}
              value={dr.retentionDays}
              onChange={(e) =>
                setLocalOrg({
                  ...localOrg,
                  config: {
                    ...localOrg.config,
                    draftRetention: { ...dr, retentionDays: Number(e.target.value || 30) },
                  },
                })
              }
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
          </div>
          <div>
            <label className="font-semibold text-slate-700 block mb-1">
              Expiry Warning Days Before Deletion
            </label>
            <input
              type="number"
              min={1}
              max={30}
              value={dr.expiryWarningDays}
              onChange={(e) =>
                setLocalOrg({
                  ...localOrg,
                  config: {
                    ...localOrg.config,
                    draftRetention: { ...dr, expiryWarningDays: Number(e.target.value || 5) },
                  },
                })
              }
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
          </div>
          <div>
            <label className="font-semibold text-slate-700 block mb-1">
              Max Extension Days Allowed
            </label>
            <input
              type="number"
              min={0}
              max={90}
              value={dr.maxExtensionDays}
              onChange={(e) =>
                setLocalOrg({
                  ...localOrg,
                  config: {
                    ...localOrg.config,
                    draftRetention: { ...dr, maxExtensionDays: Number(e.target.value || 15) },
                  },
                })
              }
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
          </div>
          <label className="inline-flex items-center gap-2 font-semibold text-slate-700">
            <input
              type="checkbox"
              checked={dr.autoDeleteExpiredDrafts}
              onChange={(e) =>
                setLocalOrg({
                  ...localOrg,
                  config: {
                    ...localOrg.config,
                    draftRetention: { ...dr, autoDeleteExpiredDrafts: e.target.checked },
                  },
                })
              }
            />
            Auto-Delete Expired Drafts (Submitted records unaffected)
          </label>
          <label className="inline-flex items-center gap-2 font-semibold text-slate-700">
            <input
              type="checkbox"
              checked={dr.allowExtension}
              onChange={(e) =>
                setLocalOrg({
                  ...localOrg,
                  config: {
                    ...localOrg.config,
                    draftRetention: { ...dr, allowExtension: e.target.checked },
                  },
                })
              }
            />
            Allow Directors to Extend Active Drafts
          </label>
        </div>
      </div>
    );
  }

  return null;
}
