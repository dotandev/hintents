// Copyright 2026 Erst Users
// SPDX-License-Identifier: Apache-2.0

import PublishGuide from '@/components/publish/PublishGuide';

export const metadata = {
  title: 'Verify your contract build · Erstt explorer',
  description:
    'Link a deployed Soroban contract to the GitHub Actions run that built it (SEP-55), then check the attestation from the browser.',
};

export default function PublishPage() {
  return <PublishGuide />;
}
