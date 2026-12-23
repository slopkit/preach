# preach

- Publish touches only its own prefix, and only when the prefix is empty or holds the `.preach` marker: the prefix may belong to someone else.
- Keep the component YAML thin and put logic in `scripts/`. The jobs run those scripts from a copy of preach fetched at `preach_ref`, not from the consumer's checkout.
