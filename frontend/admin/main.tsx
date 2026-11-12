import { boot } from '../src/boot';
import { adminRoutes } from './router';

// The admin dashboard: superadmins and administrators, at its own address.
boot('ADMIN', adminRoutes);
