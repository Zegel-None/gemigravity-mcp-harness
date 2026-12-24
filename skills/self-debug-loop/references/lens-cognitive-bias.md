# Cognitive-Bias Audit Lens

Premise: models, like humans, tend to generate evidence that supports their
hypothesis rather than evidence that falsifies it. Simple self-debiasing
prompts show no statistically significant per-bias effect. Debiasing must be
structural, not introspective.

## Structural debiasing

1. **Adversarial role switch.** For the fix hypothesis, have an independent
   instance or independent channel generate falsification inputs. Do not let
   the same reasoning chain both propose the hypothesis and search for
   confirming evidence.
2. **Test what you are sure cannot be wrong.** List the components you believe
   are definitely correct, and run one minimal check on them first.
3. **Bias ledger, separate from the hypothesis ledger.** Each round record:
   - what you are inclined to believe
   - which counter-evidence you ignored or dismissed as "probably irrelevant"
   Bias entries are not deleted; they are marked as corrected or uncorrected.
4. **Audit the hypothesis generator.** If several hypotheses are "close but
   never hit", check whether you are circling an undeclared prior.

## Output

- The bias ledger for this debug session.
- Which counter-evidence was previously dismissed and re-examined.
