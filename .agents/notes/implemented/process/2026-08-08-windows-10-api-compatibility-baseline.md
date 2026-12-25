# Agent Note: Windows 10 API compatibility baseline and desktop verification

Status: implemented

## Problem
The hosted Windows Server image can share a build number with a desktop OS.
It cannot demonstrate Windows 10 or Windows 11 client behavior.
We still need a precise compatibility claim that prevents accidental Win11-only
imports or an implicit lower-OS fallback.

## Decision
1. The candidate's supported API/build baseline is Windows 10 22H2
   (10.0.19045) or later. It is not a claim of physical Windows 10
   conformance.
2. The native runner uses `RtlGetVersion` before accepting an invocation.
   Versions below 10.0.19045 receive a typed, fail-closed error and execute no
   Shell. A PE-subsystem override is deliberately not used because the GNU
   Windows linker variant produced an unloadable binary with that override.
3. The runner manifest contains the exact `minimumWindowsVersion` value; the
   TypeScript resolver rejects a missing or different value. The API audit must
   use only APIs whose documented minimum version is no later than Windows 10.
4. Record Windows 10 build 19045 and Windows 11 client results separately
   using the [desktop workflow](../../../../.github/workflows/windows-desktop-auto.yml).
   A missing client remains unverified. Server runs cover regressions only.
5. This changes only the candidate compatibility objective. It neither marks
   Windows production-supported nor removes the separate native evidence and
   release-gate requirements for production qualification.

## Alternatives considered

Build-only classification would count Server as Windows 11. Check the OS product
type and build together before running the shared sandbox scenarios.

## Consequences
- A future Win11-only API import, an altered manifest baseline, or an older
  Windows invocation is detected by build/review, manifest validation, or the
  startup gate instead of silently changing compatibility.
- The [current design](../../../../docs/plans/2026-12-22-deterministic-authorization.md)
  requires actual client evidence for a parity claim. API compatibility can still
  be checked independently.
