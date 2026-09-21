-- Fixes the wording of the weights-must-total-100 error.
--
-- In a plpgsql RAISE format string, `%%` is a literal percent sign and `%`
-- substitutes the next argument, and the string is read left to right. So
-- `%%%` parsed as `%%` followed by `%`, and the message came out as
--
--   ...component weights totalling %0.00, but an ACTIVE scheme must total 100%
--
-- with the sign in front of the number. There is no three-character escape
-- that puts it on the other side, so the message no longer tries: it says
-- "percent" in words, which is unambiguous in a way the escaping is not.
--
-- Replaced in a follow-up rather than edited in place, because the original
-- migration has already been applied and rewriting it would invalidate its
-- checksum and demand a database reset for a wording change.

CREATE OR REPLACE FUNCTION assert_component_weights_sum_to_100()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_scheme_id uuid;
  v_status    config_status;
  v_name      text;
  v_total     numeric(6,2);
BEGIN
  IF TG_TABLE_NAME = 'assessment_schemes' THEN
    v_scheme_id := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    v_scheme_id := OLD.assessment_scheme_id;
  ELSE
    v_scheme_id := NEW.assessment_scheme_id;
  END IF;

  SELECT status, name INTO v_status, v_name
    FROM assessment_schemes WHERE id = v_scheme_id;

  -- The scheme may have been deleted in this same transaction, and a DRAFT is
  -- allowed to be incomplete — that is what DRAFT means. A RETIRED scheme is
  -- not held to the sum either: nothing is being marked against it any more.
  IF v_status IS NULL OR v_status <> 'ACTIVE' THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(sum(weight_percent), 0) INTO v_total
    FROM assessment_components WHERE assessment_scheme_id = v_scheme_id;

  IF v_total <> 100.00 THEN
    RAISE EXCEPTION
      'Assessment scheme "%" has component weights totalling % percent, but an active scheme must total exactly 100 percent',
      v_name, v_total
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NULL;
END;
$$;
