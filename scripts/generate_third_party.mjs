#!/usr/bin/env node
/**
 * 零依赖生成第三方声明与直接依赖级 SPDX SBOM。
 * 范围如实限定为 direct-dependencies-only，不冒充完整 Docker 镜像 SBOM。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");

function sha256(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function spdxId(id) {
  return "SPDXRef-Package-" + String(id).replace(/[^A-Za-z0-9.-]+/g, "-");
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function resolveThirdPartyComponents(root = ROOT) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "third_party/manifest.json"), "utf8"));
  const dockerfile = fs.readFileSync(path.join(root, "Dockerfile"), "utf8");
  const requirements = fs.readFileSync(path.join(root, "requirements.txt"), "utf8");
  const browser = JSON.parse(fs.readFileSync(path.join(root, "doubao_gui/browser_runtime.json"), "utf8"));
  return manifest.components.map((component) => {
    let version = null;
    let artifactChecksum = null;
    if (component.versionSource === "requirements") {
      const match = requirements.match(/^websocket-client\s*(.+)$/m);
      version = match ? match[1].trim() : null;
    } else if (component.versionSource === "dockerfile:base") {
      const match = dockerfile.match(/^FROM\s+(\S+)/m);
      version = match ? match[1] : null;
    } else if (component.versionSource && component.versionSource.startsWith("dockerfile:")) {
      const pkg = component.versionSource.slice("dockerfile:".length);
      const match = dockerfile.match(new RegExp("\\b" + escapeRegExp(pkg) + "=([^\\s\\\\]+)"));
      version = match ? match[1] : null;
    } else if (component.versionSource === "browserRuntime") {
      version = browser.version || null;
      artifactChecksum = browser.sha256 ? { algorithm: "SHA256", checksumValue: browser.sha256 } : null;
    }
    if (!version) throw new Error("THIRD_PARTY_VERSION_MISSING " + component.id);
    let licenseText = "";
    let licenseChecksum = null;
    if (component.licenseFile) {
      const data = fs.readFileSync(path.join(root, component.licenseFile));
      licenseText = data.toString("utf8");
      licenseChecksum = sha256(data);
    }
    return { ...component, version, artifactChecksum, licenseText, licenseChecksum };
  });
}

export function buildThirdPartyArtifacts(root = ROOT, env = process.env) {
  const components = resolveThirdPartyComponents(root);
  const sourceFingerprint = sha256(JSON.stringify(components.map(({ licenseText, ...rest }) => rest)));
  const epoch = /^\d+$/.test(String(env.SOURCE_DATE_EPOCH || "")) ? Number(env.SOURCE_DATE_EPOCH) : 0;
  const created = new Date(epoch * 1000).toISOString();
  const namespace = "https://github.com/chinayury/doubao-session-demo/spdx/" + sourceFingerprint;
  const rootId = spdxId("doubao-session-tool");
  const packages = [{
    SPDXID: rootId,
    name: "doubao-session-tool",
    versionInfo: "0.1.0",
    downloadLocation: "https://github.com/chinayury/doubao-session-demo",
    filesAnalyzed: false,
    licenseDeclared: "AGPL-3.0-or-later",
    copyrightText: "Copyright (C) 2026 智维ITMSKY",
    supplier: "Organization: 智维ITMSKY",
    originator: "Organization: 智维ITMSKY",
  }];
  const relationships = [
    { spdxElementId: "SPDXRef-DOCUMENT", relationshipType: "DESCRIBES", relatedSpdxElement: rootId },
  ];
  const extractedLicenses = [];
  const noticeSections = [];

  for (const component of components) {
    const id = spdxId(component.id);
    const pkg = {
      SPDXID: id,
      name: component.name,
      versionInfo: component.version,
      downloadLocation: component.source,
      filesAnalyzed: false,
      licenseDeclared: component.license,
      copyrightText: component.copyright,
      sourceInfo: component.licenseFile || component.termsUrl || component.source,
    };
    if (component.artifactChecksum) pkg.checksums = [component.artifactChecksum];
    if (component.notes) pkg.comment = component.notes;
    packages.push(pkg);
    relationships.push({ spdxElementId: rootId, relationshipType: "CONTAINS", relatedSpdxElement: id });
    if (component.license === "LicenseRef-Google-Chrome-Terms") {
      extractedLicenses.push({
        licenseId: component.license,
        name: "Google Chrome Terms of Service",
        extractedText: "Chrome for Testing is distributed under the Google Chrome Terms of Service: " + component.termsUrl,
      });
    }
    noticeSections.push([
      "=".repeat(78),
      component.name + " " + component.version,
      "SPDX-License-Identifier: " + component.license,
      "Copyright: " + component.copyright,
      "Source: " + component.source,
      component.licenseFile ? ("License snapshot: " + component.licenseFile + " (sha256 " + component.licenseChecksum + ")") : (component.termsUrl ? ("Terms: " + component.termsUrl) : ""),
      component.notes ? ("Notes: " + component.notes) : "",
      component.licenseText ? ("\n" + component.licenseText.trim() + "\n") : "",
    ].filter(Boolean).join("\n"));
  }

  const spdx = {
    spdxVersion: "SPDX-2.3",
    dataLicense: "CC0-1.0",
    SPDXID: "SPDXRef-DOCUMENT",
    name: "doubao-session-tool-0.1.0-direct-dependencies",
    documentNamespace: namespace,
    creationInfo: { created, creators: ["Tool: generate_third_party.mjs"] },
    packages,
    relationships,
    extractedLicenses,
    comment: "Scope: direct-dependencies-only. This document is not a complete Docker image SBOM.",
  };
  const notices = [
    "THIRD-PARTY NOTICES — doubao-session-tool v0.1.0",
    "Generated: " + created,
    "Scope: direct-dependencies-only; not a complete Docker image SBOM.",
    "Project license: AGPL-3.0-or-later",
    "",
    ...noticeSections,
  ].join("\n\n") + "\n";
  return { notices, spdx: JSON.stringify(spdx, null, 2) + "\n", components, sourceFingerprint };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const outDir = process.argv[2] ? path.resolve(process.argv[2]) : ROOT;
  const artifacts = buildThirdPartyArtifacts(ROOT);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "THIRD_PARTY_NOTICES.txt"), artifacts.notices);
  fs.writeFileSync(path.join(outDir, "sbom.spdx.json"), artifacts.spdx);
  console.log("THIRD_PARTY_ARTIFACTS_OK components=" + artifacts.components.length);
}
