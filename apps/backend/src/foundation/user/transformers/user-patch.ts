import type { FieldMask } from '@bufbuild/protobuf/wkt';
import { AppError } from '../../../kernel/errors';
import type { UserStatus } from '../constants/user.enums';
import { UpdateUserDto } from '../dto/update-user.dto';

/** The updatable fields, as both user services' UpdateUserRequest carry them. */
interface UpdateFields {
  name: string;
  email: string;
  password: string;
  age: number;
  status: string;
  updateMask?: FieldMask;
}

/**
 * The fields an update writes: with an update_mask (AIP-134), exactly the
 * listed ones, zero values included, which is the only way to set age to 0. A
 * listed field that cannot be empty (name, email, password, status) but is,
 * and a path that is not updatable, are validation errors.
 */
export function patchFromMask(req: UpdateFields): UpdateUserDto {
  const dto = new UpdateUserDto();
  const violations: { field: string; description: string }[] = [];
  const required = (field: string, value: string) => {
    if (value) return true;
    violations.push({ field, description: `${field} cannot be cleared` });
    return false;
  };
  for (const path of new Set(req.updateMask?.paths)) {
    switch (path) {
      case 'name':
      case 'email':
      case 'password':
        if (required(path, req[path])) dto[path] = req[path];
        break;
      case 'status':
        if (required(path, req.status)) dto.status = req.status as UserStatus;
        break;
      case 'age':
        dto.age = req.age;
        break;
      default:
        violations.push({
          field: 'update_mask',
          description: `${path} is not an updatable field`,
        });
    }
  }
  if (violations.length > 0) throw AppError.validation(violations);
  return dto;
}

/** Clients older than the mask: a field at its proto zero value is not set. */
export function patchFromSetFields(req: UpdateFields): UpdateUserDto {
  const dto = new UpdateUserDto();
  if (req.name) dto.name = req.name;
  if (req.email) dto.email = req.email;
  if (req.password) dto.password = req.password;
  if (req.age) dto.age = req.age;
  if (req.status) dto.status = req.status as UserStatus;
  return dto;
}
