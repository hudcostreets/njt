"""Cloudflare infrastructure for njt, in the HCCS account.

Pulumi owns the data resources; Worker scripts (with their crons and bindings) are deployed by
wrangler from `../workers`. Same split as `ctbk/infra` and `crashes/infra`.
"""
from os import environ

from pulumi import ResourceOptions, export
from pulumi_cloudflare import R2Bucket, WorkersKvNamespace

account_id = environ['CLOUDFLARE_ACCOUNT_ID']

# Raw feed archive. Private: no public domain. Anything we publish goes in a separate bucket.
# Losing this would lose data NJT doesn't offer again, hence `protect`.
bucket = R2Bucket(
    'njt',
    account_id=account_id,
    name='njt',
    location='ENAM',  # Eastern North America
    opts=ResourceOptions(protect=True),
)

# The NJT API token shared by the Workers. Disposable: they log in again if it's missing.
state = WorkersKvNamespace(
    'njt-state',
    account_id=account_id,
    title='njt-state',
)

export('bucket', bucket.name)
# `[[kv_namespaces]].id` in `workers/{poller,monitor}/wrangler.toml`
export('kv_namespace_id', state.id)
