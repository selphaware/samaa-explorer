# Hosting: samaa.selpha.com

The site is the contents of `app/`, unchanged: static files, no build step, no backend. The
browser calls hips2fits and SIMBAD directly, so AWS only ever serves about 300 KB of files.

## What exists in AWS

| Stack | Region | Template | Holds |
|---|---|---|---|
| `samaa-selpha-cert` | us-east-1 | `cert.yaml` | The TLS certificate for `samaa.selpha.com` (CloudFront only takes certificates from us-east-1), validated through a DNS record in the `selpha.com` zone |
| `samaa-selpha` | eu-west-2 | `site.yaml` | Private S3 bucket `samaa-selpha-site-<account id>`, the CloudFront distribution that is the only thing allowed to read it, the response-headers policy, and the `A` / `AAAA` records for `samaa.selpha.com` |
| `samaa-selpha-ci` | eu-west-2 | `ci.yaml` | The deploy-only IAM role GitHub Actions uses to publish |

Request path: browser → CloudFront (HTTPS, HTTP/2 and 3, gzip/brotli) → S3. The bucket blocks all
public access; only this distribution can read it.

There is no passcode. The page holds no private data, has no backend of ours to protect, and the
two services it reads are public, so there is nothing a login would guard.

## What it costs

Nothing runs while the site is idle. S3 stores under 1 MB (a fraction of a penny a month), the
certificate and the DNS alias queries are free, and CloudFront's always-free allowance (1 TB and
10 million requests a month, shared across the account) is far above what this site will use.
The `selpha.com` hosted zone is already paid for by the other sites.

## Headers

`site.yaml` sets, on every response: a Content-Security-Policy that lets the page load only its
own files and call only `alasky.cds.unistra.fr`, `alaskybis.cds.unistra.fr` and
`simbad.cds.unistra.fr`; `Strict-Transport-Security`; `X-Content-Type-Options: nosniff`;
`X-Frame-Options: DENY`; and `Referrer-Policy: strict-origin-when-cross-origin`.

If the page ever needs another data provider, add its host to `connect-src` in `site.yaml` and
update the stack, or the browser will refuse the request.

## Publish a change

Merging to `main` publishes. `.github/workflows/publish.yml` runs on every push to `main` that
touches `app/`: it runs the gate (`verify/smoke_test.py`, live against hips2fits and SIMBAD) on a
GitHub runner and, only on `GATE PASS`, runs `deploy/publish.py`. A failing gate or an unreachable
CDS service publishes nothing; re-run the workflow from the Actions tab when the service is back.

When a CDS service is down the gate cannot run at all (exit 3, HARNESS ERROR). To publish anyway,
start the workflow by hand with `publish_during_outage` ticked, or put `[publish-during-outage]`
in the commit message. That publishes code the gate has not checked, so use it knowingly. A real
gate failure (exit 1) blocks whatever you ask.

The workflow signs in to AWS as `samaa-selpha-github-deploy` (stack `samaa-selpha-ci`, template
`ci.yaml`). That role can write the site bucket and invalidate the site's cache, and nothing else,
and only workflow runs of this repository on the listed branches can assume it. No AWS keys are
stored in GitHub. The role's ARN is read from the repository secret `AWS_DEPLOY_ROLE_ARN`, so the
AWS account id is not written anywhere in this repository and is masked in the workflow logs (a
plain variable would be printed there); if the secret is missing the workflow still runs the gate
and then says that nothing was published.

`deploy/publish.py` uploads every file under `app/` with a pinned `Content-Type` and
`Cache-Control`, removes files that no longer exist, and invalidates the CloudFront cache. It can
also be run by hand with the AWS CLI signed in (`--dry-run` lists what would go and sends nothing):

```
E:\CODE\samaa-explorer\.venv\Scripts\python.exe deploy\publish.py
```

Two files belong to a schedule, not to a publish: `.github/workflows/live-data.yml` signs in as the same role
and puts fresh satellite orbits (every six hours) and spacecraft tracks (weekly) at `data/sky/satellites.json`
and `data/sky/craft.json`. `publish.py` uploads the empty copies in the repository only if the bucket has none.

Caching: the two scheduled files are kept for half an hour; `index.html` is revalidated on every visit; CSS, JS and `presets.json` are kept for at
most five minutes; fonts and images for 30 days.

## Change the infrastructure

```
aws cloudformation deploy --region eu-west-2 --stack-name samaa-selpha --template-file deploy/site.yaml --parameter-overrides CertificateArn=<arn from the cert stack>
```

## Take it down

Empty the bucket (`aws s3 rm s3://samaa-selpha-site-<account id> --recursive`), delete the
`samaa-selpha-ci` and `samaa-selpha` stacks in eu-west-2, then the `samaa-selpha-cert` stack in us-east-1.
